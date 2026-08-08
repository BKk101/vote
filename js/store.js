// 데이터 계층 — Firestore / Auth 접근은 전부 이 파일에만 존재한다.
// 백엔드를 바꾸거나 로컬 목(mock)으로 갈아끼울 때 이 파일 하나만 교체하면 된다.
//
// 문서 구조 (firestore.rules와 짝을 이룬다)
//   polls/current                  설정 — 관리자만 쓰기
//   polls/current/counts/{id}      항목별 카운터 { n } — 누구나 +1만
//   system/adminCheck              관리자 확인용 — 실제 문서는 없다(규칙만 존재)
//
// 카운터를 항목별 문서로 쪼갠 이유: 보안 규칙이 "n이 정확히 1 늘었는가"를 검증하려면
// 값 하나짜리 문서여야 한다. 맵 안의 키가 얼마나 바뀌었는지는 규칙에서 알 수 없다
// (affectedKeys()는 Set이라 값을 꺼낼 수 없다). 덤으로 문서당 쓰기 한도도 항목 수만큼 늘어난다.

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  collection,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  writeBatch,
  increment,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";

// firebase-config.js가 아직 자리표시자 그대로인지 확인한다.
// 1단계(배포 경로만 확인)를 Firebase 없이 진행할 수 있게 하기 위한 장치.
export const isConfigured =
  typeof firebaseConfig?.apiKey === "string" &&
  firebaseConfig.apiKey.length > 0 &&
  !firebaseConfig.apiKey.startsWith("PASTE_");

let db = null;
let auth = null;
let pollRef = null;
let countsCol = null;
let adminCheckRef = null;

if (isConfigured) {
  const app = initializeApp(firebaseConfig);
  db = getFirestore(app);
  auth = getAuth(app);
  pollRef = doc(db, "polls", "current");
  countsCol = collection(pollRef, "counts");
  adminCheckRef = doc(db, "system", "adminCheck");
}

function requireInit() {
  if (!db) {
    throw new Error("Firebase가 설정되지 않았습니다. js/firebase-config.js를 채워주세요.");
  }
}

const countRef = (optionId) => doc(countsCol, optionId);

/* ---------- 관리자 인증 ---------- */

/**
 * 로그인 상태 변화를 구독한다.
 * @param {(user: {uid,email,displayName}|null) => void} cb
 */
export function onAdminChange(cb) {
  if (!auth) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(auth, (user) => {
    cb(user ? { uid: user.uid, email: user.email, displayName: user.displayName } : null);
  });
}

export async function signInAdmin() {
  requireInit();
  const provider = new GoogleAuthProvider();
  await signInWithPopup(auth, provider);
}

export async function signOutAdmin() {
  requireInit();
  await signOut(auth);
}

/**
 * 로그인한 계정이 관리자인지 서버에 물어본다.
 *
 * 관리자 UID는 보안 규칙에만 있다(클라이언트에 두면 두 곳이 어긋난다).
 * 그래서 관리자만 읽을 수 있는 경로를 한 번 읽어보고 결과로 판단한다.
 * `system/adminCheck` 문서는 실제로 없어도 된다 — 없는 문서를 읽어도 규칙은
 * 평가되므로, 관리자면 "존재하지 않는 문서" 스냅샷이, 아니면 오류가 돌아온다.
 *
 * 네트워크 오류처럼 판정이 불가능한 경우는 "관리자 아님"으로 넘기지 않고
 * 그대로 던진다. 호출한 쪽이 "권한 없음"과 "확인 실패"를 구분해서 안내한다.
 * @returns {Promise<boolean>}
 */
export async function checkAdmin() {
  requireInit();
  if (!auth.currentUser) return false;

  try {
    await getDoc(adminCheckRef);
    return true;
  } catch (err) {
    if (err?.code === "permission-denied") return false;
    throw err;
  }
}

/* ---------- 항목 id ---------- */

let idSeq = 0;

/** 충돌하지 않는 항목 id를 만든다. 문서 id로 쓰이므로 `/`가 들어가면 안 된다. */
export function makeOptionId() {
  idSeq += 1;
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 6);
  return `o${t}${idSeq.toString(36)}${r}`;
}

/* ---------- 읽기 ---------- */

/** 설정 문서를 신뢰하지 않고 화면이 기대하는 모양으로 정규화한다. */
function normalizeConfig(data) {
  const options = Array.isArray(data?.options)
    ? data.options
        .filter((o) => o && typeof o.id === "string" && o.id)
        .map((o) => ({ id: o.id, label: String(o.label ?? "") }))
    : [];

  return {
    title: typeof data?.title === "string" ? data.title : "",
    options,
    resultsPublic: data?.resultsPublic === true,
  };
}

export function totalVotes(poll) {
  return Object.values(poll?.counts ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
}

/**
 * 설정과 카운터를 함께 실시간 구독한다.
 * 리스너는 둘이지만, 양쪽이 최소 한 번씩 도착한 뒤부터 합쳐서 한 번만 콜백한다.
 * @param {(poll: {title,options,counts,resultsPublic}) => void} onData
 * @param {(err: Error) => void} [onError]
 * @returns {() => void} 구독 해제 함수
 */
export function subscribe(onData, onError) {
  requireInit();

  let config = { title: "", options: [], resultsPublic: false };
  let counts = {};
  let hasConfig = false;
  let hasCounts = false;

  const emit = () => {
    if (!hasConfig || !hasCounts) return;
    // 화면에는 현재 항목만 보여준다. 삭제 직후 남아 있는 카운터 문서는 무시된다.
    const merged = {};
    for (const o of config.options) merged[o.id] = counts[o.id] ?? 0;
    onData({ ...config, counts: merged });
  };

  const fail = (err) => onError?.(err);

  const unsubConfig = onSnapshot(
    pollRef,
    (snap) => {
      config = snap.exists()
        ? normalizeConfig(snap.data())
        : { title: "", options: [], resultsPublic: false };
      hasConfig = true;
      emit();
    },
    fail,
  );

  const unsubCounts = onSnapshot(
    countsCol,
    (snap) => {
      counts = {};
      snap.forEach((d) => { counts[d.id] = Number(d.data()?.n) || 0; });
      hasCounts = true;
      emit();
    },
    fail,
  );

  return () => { unsubConfig(); unsubCounts(); };
}

/* ---------- 투표 (로그인 불필요) ---------- */

/**
 * 해당 항목 카운터를 원자적으로 +1 한다.
 * 보안 규칙이 `n`만, 정확히 +1만 허용하므로 다른 필드는 절대 건드리지 않는다.
 */
export async function castVote(optionId) {
  requireInit();
  const id = String(optionId ?? "");
  if (!id) throw new Error("optionId가 필요합니다.");

  await updateDoc(countRef(id), { n: increment(1) });
}

/* ---------- 관리자 전용 ---------- */

/**
 * 제목/항목을 저장하고 카운터 문서를 항목 목록과 맞춘다.
 * 남아 있는 항목은 표를 유지하고, 삭제된 항목의 카운터는 지우며, 새 항목은 0으로 만든다.
 * 배치로 커밋해 설정과 카운터가 어긋난 중간 상태가 노출되지 않는다.
 */
export async function savePoll(title, options) {
  requireInit();

  const clean = [];
  const seen = new Set();
  for (const o of options ?? []) {
    const id = String(o?.id ?? "").trim();
    const label = String(o?.label ?? "").trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    clean.push({ id, label });
  }

  const [prevSnap, countSnaps] = await Promise.all([getDoc(pollRef), getDocs(countsCol)]);
  const prev = prevSnap.exists() ? prevSnap.data() : {};
  const existing = new Set(countSnaps.docs.map((d) => d.id));
  const keep = new Set(clean.map((o) => o.id));

  const batch = writeBatch(db);

  batch.set(pollRef, {
    title: String(title ?? "").trim(),
    options: clean,
    resultsPublic: prev.resultsPublic === true,
    updatedAt: serverTimestamp(),
  });

  for (const snap of countSnaps.docs) {
    if (!keep.has(snap.id)) batch.delete(snap.ref);
  }
  for (const o of clean) {
    if (!existing.has(o.id)) batch.set(countRef(o.id), { n: 0 });
  }

  await batch.commit();
}

export async function setResultsPublic(isPublic) {
  requireInit();
  await setDoc(
    pollRef,
    { resultsPublic: isPublic === true, updatedAt: serverTimestamp() },
    { merge: true },
  );
}

/** 항목은 그대로 두고 표만 0으로 되돌린다. */
export async function resetCounts() {
  requireInit();
  const countSnaps = await getDocs(countsCol);
  if (countSnaps.empty) return;

  const batch = writeBatch(db);
  for (const snap of countSnaps.docs) batch.set(snap.ref, { n: 0 });
  await batch.commit();
}

/** 제목·항목·카운터를 전부 비운다. 공개 여부도 비공개로 되돌린다. */
export async function resetAll() {
  requireInit();
  const countSnaps = await getDocs(countsCol);

  const batch = writeBatch(db);
  for (const snap of countSnaps.docs) batch.delete(snap.ref);
  batch.set(pollRef, {
    title: "",
    options: [],
    resultsPublic: false,
    updatedAt: serverTimestamp(),
  });
  await batch.commit();
}

/* ---------- 오류 해석 ---------- */

/** Firestore 오류를 사용자에게 보여줄 한국어 문장으로 바꾼다. */
export function describeError(err) {
  const code = err?.code ?? "";
  if (code === "permission-denied") {
    return "권한이 없습니다. 보안 규칙의 관리자 UID를 확인해 주세요.";
  }
  if (code === "not-found") {
    return "항목을 찾을 수 없습니다. 관리자가 방금 항목을 바꿨을 수 있습니다.";
  }
  if (code === "unavailable") {
    return "서버에 연결할 수 없습니다. 네트워크를 확인해 주세요.";
  }
  if (code === "auth/popup-blocked") {
    return "팝업이 차단됐습니다. 브라우저에서 팝업을 허용해 주세요.";
  }
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
    return "로그인이 취소됐습니다.";
  }
  if (code === "auth/unauthorized-domain") {
    return "승인되지 않은 도메인입니다. Firebase 콘솔 Authentication → Settings에서 이 도메인을 추가해 주세요.";
  }
  return err?.message || "알 수 없는 오류가 발생했습니다.";
}

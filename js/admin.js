// 관리자 페이지 로직
//
// 집계·편집·초기화 UI는 "관리자로 확인된" 뒤에만 화면에 나온다.
// 관리자 여부는 서버에 물어본다(store.checkAdmin) — 관리자 UID는 보안 규칙에만
// 있으므로 클라이언트가 임의로 판단하지 않는다. 로그인만 한 다른 계정은
// 내용을 보지 못하고, 확인되기 전에는 구독조차 시작하지 않는다.
//
// 다만 Firestore 자체는 여전히 읽기 공개다(투표 페이지가 로그인 없이 읽어야 하므로).
// 개발자도구로 직접 조회하는 것까지는 막지 못한다. 쓰기는 보안 규칙이 막는다.

import {
  isConfigured,
  subscribe,
  savePoll,
  setResultsPublic,
  resetCounts,
  resetAll,
  makeOptionId,
  totalVotes,
  onAdminChange,
  checkAdmin,
  signInAdmin,
  signOutAdmin,
  describeError,
} from "./store.js";

const el = {
  banner: document.getElementById("banner"),
  authState: document.getElementById("auth-state"),
  authHint: document.getElementById("auth-hint"),
  signIn: document.getElementById("sign-in"),
  signOut: document.getElementById("sign-out"),
  uidBox: document.getElementById("uid-box"),
  uidValue: document.getElementById("uid-value"),
  copyUid: document.getElementById("copy-uid"),
  adminOnly: document.querySelectorAll("[data-admin-only]"),
  titleInput: document.getElementById("title-input"),
  numberRow: document.getElementById("number-row"),
  numberCount: document.getElementById("number-count"),
  numberApply: document.getElementById("number-apply"),
  editor: document.getElementById("option-editor"),
  editorEmpty: document.getElementById("editor-empty"),
  addOption: document.getElementById("add-option"),
  save: document.getElementById("save"),
  reload: document.getElementById("reload"),
  saveState: document.getElementById("save-state"),
  publicBadge: document.getElementById("public-badge"),
  resultList: document.getElementById("result-list"),
  resultEmpty: document.getElementById("result-empty"),
  total: document.getElementById("total"),
  togglePublic: document.getElementById("toggle-public"),
  resetCounts: document.getElementById("reset-counts"),
  resetAll: document.getElementById("reset-all"),
  toast: document.getElementById("toast"),
  presets: document.querySelectorAll("[data-preset]"),
};

/** 서버 최신 상태 */
let remote = null;
/** 편집 중인 초안 — 저장 전까지 서버에 반영되지 않는다 */
let draft = { title: "", options: [] };
/** 초안이 서버와 달라졌는가 */
let dirty = false;

let toastTimer = null;

/* ---------- 공통 UI ---------- */

function showBanner(message) {
  el.banner.textContent = message;
  el.banner.hidden = false;
}

function hideBanner() {
  el.banner.hidden = true;
}

function showToast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 1800);
}

function setSaveState(text, tone = "") {
  el.saveState.textContent = text;
  el.saveState.className = `save-state ${tone}`.trim();
}

function markDirty() {
  dirty = true;
  el.reload.hidden = remote === null;
  setSaveState("저장하지 않은 변경 사항이 있습니다", "dirty");
}

function markClean() {
  dirty = false;
  el.reload.hidden = true;
}

/** 쓰기 작업 공통 래퍼 — 버튼 잠금 · 오류 배너 처리를 한곳에 모은다. */
async function run(button, action, okMessage) {
  if (button) button.disabled = true;
  try {
    await action();
    hideBanner();
    if (okMessage) showToast(okMessage);
    return true;
  } catch (err) {
    console.error(err);
    showBanner(describeError(err));
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- 로그인 ---------- */

/** 관리자 전용 영역(집계·편집·초기화)의 표시 여부 */
function showAdminSections(visible) {
  el.adminOnly.forEach((node) => { node.hidden = !visible; });
}

function setAuthMessage(message, hint, tone = "") {
  el.authState.textContent = message;
  el.authState.className = `auth-state ${tone}`.trim();
  el.authHint.textContent = hint ?? "";
  el.authHint.hidden = !hint;
}

function whoIs(user) {
  return user.displayName || user.email || "이 계정";
}

function setSignedOutUI(message, hint) {
  setAuthMessage(message, hint);
  el.signIn.hidden = !isConfigured;
  el.signOut.hidden = true;
  el.uidBox.hidden = true;
  showAdminSections(false);
}

/** 로그인은 됐다 — 관리자 여부에 따라 본문만 갈린다. UID는 항상 보여준다(규칙 설정용). */
function setSignedInUI(user, { message, hint, tone = "", admin = false }) {
  setAuthMessage(message, hint, tone);
  el.signIn.hidden = true;
  el.signOut.hidden = false;
  el.uidValue.textContent = user.uid;
  el.uidBox.hidden = false;
  showAdminSections(admin);
}

function setCheckingUI(user) {
  setSignedInUI(user, { message: `${whoIs(user)} · 관리자 권한 확인 중…` });
}

function setAdminUI(user) {
  setSignedInUI(user, { message: `${whoIs(user)} 로그인됨`, admin: true });
}

function setDeniedUI(user) {
  setSignedInUI(user, {
    message: "관리자 계정이 아닙니다.",
    hint:
      `${whoIs(user)}(으)로 로그인했지만 이 계정은 투표 내용을 볼 수 없습니다. ` +
      "관리자 UID로 로그인했는데도 이 화면이라면, firestore.rules를 최신 내용으로 게시했는지 확인하세요.",
    tone: "deny",
  });
}

function setCheckFailedUI(user, err) {
  setSignedInUI(user, {
    message: "관리자 권한을 확인하지 못했습니다.",
    hint: `${describeError(err)} 새로고침해 주세요.`,
    tone: "deny",
  });
}

el.signIn.addEventListener("click", () => run(el.signIn, signInAdmin));
el.signOut.addEventListener("click", () => run(el.signOut, signOutAdmin));

el.copyUid.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(el.uidValue.textContent);
    showToast("UID를 복사했습니다");
  } catch {
    // 클립보드 권한이 없으면 직접 선택할 수 있게 범위만 잡아준다.
    const range = document.createRange();
    range.selectNodeContents(el.uidValue);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    showToast("복사하지 못했습니다. 직접 복사해 주세요.");
  }
});

/* ---------- 항목 편집기 ---------- */

function renderEditor() {
  el.editor.replaceChildren(
    ...draft.options.map((opt, index) => {
      const li = document.createElement("li");
      li.className = "editor-row";
      li.dataset.id = opt.id;

      const num = document.createElement("span");
      num.className = "editor-index";
      num.textContent = `${index + 1}.`;

      const input = document.createElement("input");
      input.type = "text";
      input.className = "input";
      input.value = opt.label;
      input.placeholder = "항목 이름";
      input.autocomplete = "off";
      input.setAttribute("aria-label", `항목 ${index + 1} 이름`);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn-icon";
      remove.dataset.action = "remove";
      remove.textContent = "×";
      remove.title = "항목 삭제";
      remove.setAttribute("aria-label", `항목 ${index + 1} 삭제`);

      li.append(num, input, remove);
      return li;
    }),
  );

  el.editorEmpty.hidden = draft.options.length > 0;
}

// 라벨 입력은 재렌더 없이 초안만 갱신한다(재렌더하면 포커스가 날아간다).
el.editor.addEventListener("input", (event) => {
  const input = event.target;
  if (input.tagName !== "INPUT") return;
  const id = input.closest(".editor-row")?.dataset.id;
  const opt = draft.options.find((o) => o.id === id);
  if (!opt) return;
  opt.label = input.value;
  markDirty();
});

el.editor.addEventListener("click", (event) => {
  const btn = event.target.closest('[data-action="remove"]');
  if (!btn) return;
  const id = btn.closest(".editor-row")?.dataset.id;
  draft.options = draft.options.filter((o) => o.id !== id);
  renderEditor();
  markDirty();
});

el.addOption.addEventListener("click", () => {
  draft.options.push({ id: makeOptionId(), label: "" });
  renderEditor();
  markDirty();
  el.editor.querySelector(".editor-row:last-child .input")?.focus();
});

el.titleInput.addEventListener("input", () => {
  draft.title = el.titleInput.value;
  markDirty();
});

/* ---------- 프리셋 ---------- */

function applyPresetOptions(labels) {
  draft.options = labels.map((label) => ({ id: makeOptionId(), label }));
  renderEditor();
  markDirty();
}

el.presets.forEach((btn) => {
  btn.addEventListener("click", () => {
    const kind = btn.dataset.preset;

    el.presets.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    el.numberRow.hidden = kind !== "number";

    if (kind === "yesno") {
      applyPresetOptions(["찬성", "반대"]);
    } else if (kind === "free") {
      applyPresetOptions([]);
      el.addOption.focus();
    } else if (kind === "number") {
      el.numberCount.focus();
      el.numberCount.select();
    }
  });
});

el.numberApply.addEventListener("click", () => {
  const n = Math.floor(Number(el.numberCount.value));
  if (!Number.isFinite(n) || n < 1 || n > 200) {
    showToast("1 ~ 200 사이의 숫자를 입력하세요");
    el.numberCount.focus();
    return;
  }
  applyPresetOptions(Array.from({ length: n }, (_, i) => String(i + 1)));
});

/* ---------- 저장 / 되돌리기 ---------- */

function loadDraftFromRemote() {
  draft = {
    title: remote.title,
    options: remote.options.map((o) => ({ ...o })),
  };
  el.titleInput.value = draft.title;
  renderEditor();
  markClean();
  // 방금 저장해서 돌아온 스냅샷이면 "저장됨" 표시를 지우지 않는다.
  if (!el.saveState.classList.contains("ok")) setSaveState("");
}

el.save.addEventListener("click", async () => {
  const usable = draft.options.filter((o) => o.label.trim() !== "");
  if (usable.length !== draft.options.length) {
    if (!confirm("이름이 비어 있는 항목이 있습니다. 해당 항목은 저장되지 않습니다. 계속할까요?")) return;
  }

  setSaveState("저장 중…");
  const ok = await run(el.save, () => savePoll(draft.title, draft.options), "저장했습니다");
  if (ok) {
    // 저장 결과가 스냅샷으로 돌아오면 loadDraftFromRemote()가 초안을 정리한다.
    markClean();
    setSaveState("저장됨", "ok");
  } else {
    setSaveState("저장 실패", "dirty");
  }
});

el.reload.addEventListener("click", () => {
  if (!remote) return;
  if (!confirm("편집 중인 내용을 버리고 서버 내용으로 되돌릴까요?")) return;
  loadDraftFromRemote();
  showToast("서버 내용을 불러왔습니다");
});

/* ---------- 공개 토글 ---------- */

el.togglePublic.addEventListener("click", async () => {
  if (!remote) return;
  const next = !remote.resultsPublic;
  await run(
    el.togglePublic,
    () => setResultsPublic(next),
    next ? "결과를 공개했습니다" : "결과를 비공개로 전환했습니다",
  );
});

/* ---------- 초기화 ---------- */

el.resetCounts.addEventListener("click", async () => {
  if (!confirm("모든 항목의 표를 0으로 되돌립니다. 항목은 유지됩니다.\n계속할까요?")) return;
  await run(el.resetCounts, resetCounts, "표를 0으로 리셋했습니다");
});

el.resetAll.addEventListener("click", async () => {
  if (!confirm("제목 · 항목 · 표를 전부 삭제합니다. 되돌릴 수 없습니다.\n계속할까요?")) return;
  await run(el.resetAll, resetAll, "투표를 전부 삭제했습니다");
});

/* ---------- 실시간 집계 ---------- */

function renderResults(poll) {
  const total = totalVotes(poll);

  el.resultList.replaceChildren(
    ...poll.options.map((opt) => {
      const count = poll.counts[opt.id] ?? 0;
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;

      const li = document.createElement("li");
      li.className = "result-row";

      const head = document.createElement("div");
      head.className = "result-head";

      const label = document.createElement("span");
      label.className = "result-label";
      label.textContent = opt.label;

      const num = document.createElement("span");
      num.className = "result-num";
      const strong = document.createElement("strong");
      strong.textContent = String(count);
      num.append(strong, `표 · ${pct}%`);

      head.append(label, num);

      const bar = document.createElement("div");
      bar.className = "bar";
      const fill = document.createElement("div");
      fill.className = "bar-fill";
      fill.style.width = `${pct}%`;
      bar.append(fill);

      li.append(head, bar);
      return li;
    }),
  );

  el.resultEmpty.hidden = poll.options.length > 0;
  el.total.textContent = String(total);
}

function renderPublicState(poll) {
  el.publicBadge.textContent = poll.resultsPublic ? "공개 중" : "비공개";
  el.publicBadge.className = poll.resultsPublic ? "badge badge-on" : "badge badge-off";
  el.togglePublic.textContent = poll.resultsPublic ? "결과 비공개로 전환" : "결과 공개하기";
}

/* ---------- 구독 (관리자 확인 후에만) ---------- */

let unsubscribePoll = null;

function startSubscription() {
  if (unsubscribePoll) return;

  unsubscribePoll = subscribe(
    (poll) => {
      hideBanner();
      remote = poll;

      renderResults(poll);
      renderPublicState(poll);

      if (!dirty) {
        loadDraftFromRemote();
      } else {
        el.reload.hidden = false;
      }
    },
    (err) => {
      console.error(err);
      showBanner(describeError(err));
    },
  );
}

/** 구독을 끊고 화면에 남은 내용을 지운다 — 관리자가 아닌 상태로 넘어갈 때. */
function stopSubscription() {
  unsubscribePoll?.();
  unsubscribePoll = null;

  remote = null;
  draft = { title: "", options: [] };
  dirty = false;

  el.titleInput.value = "";
  el.reload.hidden = true;
  setSaveState("");
  renderEditor();
  renderResults({ options: [], counts: {} });
  renderPublicState({ resultsPublic: false });
}

/* ---------- 시작 ---------- */

renderEditor();
renderResults({ options: [], counts: {} });

if (!isConfigured) {
  showBanner("Firebase 설정이 필요합니다 — js/firebase-config.js");
  setSignedOutUI("Firebase 설정 전입니다.", "js/firebase-config.js를 채운 뒤 새로고침하세요.");
} else {
  setSignedOutUI("로그인 상태 확인 중…");

  // 로그인 상태가 연달아 바뀌면 늦게 끝난 권한 확인이 최신 상태를 덮어쓸 수 있다.
  // 확인을 시작한 시점의 번호를 들고 있다가, 그 사이 상태가 바뀌었으면 결과를 버린다.
  let authRun = 0;

  onAdminChange(async (user) => {
    const run = ++authRun;

    if (!user) {
      stopSubscription();
      setSignedOutUI(
        "관리자 로그인이 필요합니다.",
        "관리자 계정으로 로그인해야 실시간 집계·편집·초기화가 보입니다.",
      );
      return;
    }

    setCheckingUI(user);

    let allowed = false;
    try {
      allowed = await checkAdmin();
    } catch (err) {
      if (run !== authRun) return;
      console.error(err);
      stopSubscription();
      setCheckFailedUI(user, err);
      return;
    }

    if (run !== authRun) return;

    if (allowed) {
      setAdminUI(user);
      startSubscription();
    } else {
      stopSubscription();
      setDeniedUI(user);
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  window.addEventListener("offline", () => showBanner("오프라인 상태입니다."));
  window.addEventListener("online", hideBanner);
}

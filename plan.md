# 웹 투표 페이지 구현 계획

GitHub Pages 정적 호스팅 + Firebase Firestore 기반 실시간 무기명 투표 사이트.

---

## 1. 확정된 요구사항

| 항목 | 결정 |
|---|---|
| 호스팅 | GitHub Pages (정적) |
| 프론트엔드 | 바닐라 HTML / CSS / JS (빌드 과정 없음) |
| 데이터 저장 | Firebase Firestore |
| 페이지 | `/vote` (투표), `/vote/admin` (관리자) |
| 투표 방식 | 무기명, 중복 투표 체크 없음 |
| 관리자 인증 | 없음 (URL을 아는 사람은 누구나 접근) |
| 결과 공개 | 기본 비공개, 관리자가 공개 버튼으로 전환 |
| 실시간성 | 관리자 화면은 항상 실시간, 공개 시 투표 페이지도 실시간 |

### 기능 명세

**투표 페이지 `/vote`**
- 관리자가 만든 항목이 버튼 목록으로 표시
- 항목을 누르면 해당 항목 카운트 +1, "투표 완료" 피드백
- 중복 체크 없음 → 다시 눌러도 계속 반영됨
- 결과 비공개 상태: 표 수 숨김
- 결과 공개 상태: 항목별 투표 수 + 막대그래프 + 총 투표 수 실시간 표시
- 항목이 아직 설정되지 않았으면 "준비 중" 안내

**관리자 페이지 `/vote/admin`**
- 투표 제목 입력
- 프리셋 3종으로 항목 생성
  1. **찬성/반대** — `찬성`, `반대` 2개 항목 자동 생성
  2. **숫자 옵션** — 전체 개수 N을 입력받아 `1` ~ `N` 항목 자동 생성
  3. **자유 생성** — 빈 목록에서 직접 항목 추가
- 생성 후에도 항목 추가 / 이름 수정 / 삭제 가능 (개수 제한 없음)
- 항목별 실시간 투표 수 + 총 투표 수 + 막대그래프
- **결과 공개 / 비공개 토글**
- **데이터 초기화 버튼** (확인 대화상자 후 실행)
  - 표만 0으로 리셋 / 투표 전체 삭제 두 가지 제공

---

## 2. 알고 있어야 할 제약

설계상 감수하기로 한 부분들. 나중에 "왜 이러지"가 되지 않도록 명시한다.

1. **결과 "비공개"는 화면 표시 수준이다.**
   관리자 페이지에 인증이 없으므로 보안 규칙이 관리자와 일반 투표자를 구분할 수 없다. 따라서 투표 수는 모든 클라이언트로 내려가고, 비공개일 때는 UI에서 가릴 뿐이다. 개발자도구를 열면 볼 수 있다.
   → 실제로 숨겨야 한다면 관리자 인증(예: Firebase Anonymous Auth + 관리자 토큰) 추가가 필요하다.

2. **누구나 데이터를 초기화할 수 있다.** 관리자 URL이 노출되면 제3자가 표를 지울 수 있다. 사용자 결정에 따라 보호를 넣지 않는다.

3. **Firestore 단일 문서 쓰기 한도는 약 1회/초(지속)**. 수십 명 규모 투표는 문제없다. 초당 수십 표가 몰리는 규모라면 항목별 문서 분리 또는 분산 카운터로 전환해야 한다 (→ 6절).

4. **Firestore 테스트 모드 보안 규칙은 30일 후 만료**된다. 아래 규칙을 직접 넣어 만료를 피한다.

---

## 3. 저장소 및 URL 구조

`/vote`, `/vote/admin` 경로를 그대로 얻으려면 **저장소 이름을 `vote`로 만든다.**

```
GitHub 저장소: <username>/vote
→ https://<username>.github.io/vote/         (투표 페이지)
→ https://<username>.github.io/vote/admin/   (관리자 페이지)
```

Pages 설정: Settings → Pages → Source `Deploy from a branch` → `main` / `(root)`

### 파일 구조

```
vote/
├── index.html              투표 페이지
├── admin/
│   └── index.html          관리자 페이지
├── css/
│   └── style.css           공통 스타일
├── js/
│   ├── firebase-config.js  Firebase 설정값 (프로젝트별로 교체)
│   ├── store.js            데이터 계층 — Firestore 접근을 여기로 전부 격리
│   ├── vote.js             투표 페이지 로직
│   └── admin.js            관리자 페이지 로직
├── .nojekyll               Jekyll 처리 비활성화
├── plan.md
└── README.md               설정 방법 안내
```

`store.js`로 Firestore 접근을 한곳에 모으는 이유: 나중에 백엔드를 바꾸거나 로컬 목(mock)으로 테스트할 때 이 파일 하나만 갈아끼우면 된다.

---

## 4. 데이터 모델

Firestore 문서 하나로 전체 상태를 관리한다. 문서 하나면 `onSnapshot` 구독도 하나로 끝나고, 설정과 집계가 항상 원자적으로 일관된다.

**경로: `polls/current`**

```js
{
  title: "점심 뭐 먹지?",           // 투표 제목
  options: [                        // 항목 목록 (순서 = 표시 순서)
    { id: "o1", label: "찬성" },
    { id: "o2", label: "반대" }
  ],
  counts: {                         // 항목 id → 투표 수
    o1: 12,
    o2: 5
  },
  resultsPublic: false,             // 결과 공개 여부
  updatedAt: <serverTimestamp>
}
```

- `id`는 생성 시각 기반 문자열 등 충돌 없는 값으로 부여한다. **라벨을 키로 쓰지 않는다** — 이름을 수정하면 표가 끊긴다.
- 투표는 `updateDoc(ref, { [`counts.${id}`]: increment(1) })` 로 처리한다. 원자적 증가라 동시 투표가 유실되지 않는다.
- 항목을 저장하면 `counts`를 새 항목 기준으로 재구성한다. 기존 항목 id는 표를 유지하고, 삭제된 항목은 counts에서 제거, 새 항목은 0으로 시작한다.

### 보안 규칙

```js
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /polls/{pollId} {
      allow read, write: if true;   // 인증 없음 — 2절 제약 참고
    }
  }
}
```

---

## 5. 구현 단계

각 단계가 끝날 때마다 눈으로 확인 가능한 상태를 만든다.

### 1단계 — 저장소와 배포 파이프라인
- `vote` 저장소 생성, GitHub Pages 활성화
- `index.html`, `admin/index.html` 뼈대 + `.nojekyll` 커밋
- 두 URL이 실제로 열리는지 확인 → **여기서 경로 문제를 먼저 잡는다**

### 2단계 — Firebase 연결
- Firebase 프로젝트 생성, Firestore 데이터베이스 생성
- 보안 규칙 적용 (4절)
- `firebase-config.js`에 설정값 작성
- `store.js` 작성 — CDN ESM 방식, 빌드 불필요

  ```html
  <script type="module" src="./js/vote.js"></script>
  ```
  ```js
  import { initializeApp } from "https://www.gstatic.com/firebasejs/<버전>/firebase-app.js";
  import { getFirestore, doc, onSnapshot, setDoc, updateDoc, increment }
    from "https://www.gstatic.com/firebasejs/<버전>/firebase-firestore.js";
  ```
  버전은 작성 시점의 최신 v10 이상을 확인해서 고정한다.

- `store.js` 공개 API
  | 함수 | 역할 |
  |---|---|
  | `subscribe(cb)` | 문서 실시간 구독, 변경 시 콜백 |
  | `savePoll(title, options)` | 제목/항목 저장 + counts 재구성 |
  | `castVote(optionId)` | 해당 항목 카운트 원자적 +1 |
  | `setResultsPublic(bool)` | 공개 여부 전환 |
  | `resetCounts()` | 모든 카운트 0으로 |
  | `resetAll()` | 제목·항목·카운트 전부 초기화 |

- 검증: 콘솔에서 `castVote()` 호출 → Firebase 콘솔에서 숫자 증가 확인

### 3단계 — 관리자 페이지
- 제목 입력 필드
- 프리셋 선택 UI (찬성/반대 · 숫자 옵션 · 자유 생성)
  - 숫자 옵션 선택 시 개수 입력 필드 노출 → 생성 시 `1`~`N` 라벨 채움
- 항목 편집 목록: 행별 이름 수정 / 삭제, 하단에 "+ 항목 추가"
- `저장` 버튼 → `savePoll()`
- 실시간 집계 영역: `subscribe()`로 항목별 수·비율·막대·총 투표 수 렌더
- `결과 공개` 토글 → `setResultsPublic()`, 현재 상태를 배지로 표시
- `데이터 초기화` → 확인 대화상자 후 `resetCounts()` / `resetAll()`

### 4단계 — 투표 페이지
- `subscribe()`로 제목·항목 렌더
- 항목이 없으면 "투표가 아직 준비되지 않았습니다" 안내
- 항목 버튼 클릭 → `castVote()` → 눌린 버튼에 짧은 확인 애니메이션
- `resultsPublic === true`일 때만 각 항목의 수·막대·총합 렌더, 스냅샷마다 갱신
- 관리자가 항목을 바꾸면 화면이 즉시 새 항목으로 교체됨

### 5단계 — 마감 처리
- 모바일 우선 반응형 (항목 버튼은 손가락으로 누르기 충분한 크기)
- 로딩 상태 / 연결 실패 배너
- 다크 모드 대응 (`prefers-color-scheme`)
- `README.md`에 Firebase 설정 방법과 관리자 URL 안내 작성

### 6단계 — 실제 배포 검증
- 실제 휴대폰 2대 + PC로 동시 접속
- PC 관리자 화면에서 표가 실시간으로 올라오는지 확인
- 공개 토글이 다른 기기 투표 페이지에 즉시 반영되는지 확인
- 초기화 후 모든 기기가 0으로 리셋되는지 확인

---

## 6. 테스트 시나리오

| 시나리오 | 기대 동작 |
|---|---|
| 항목 미설정 상태에서 `/vote` 접속 | "준비 중" 안내 표시, 오류 없음 |
| 찬성/반대 프리셋 생성 후 투표 | 두 버튼 표시, 클릭 시 카운트 증가 |
| 숫자 옵션에 `7` 입력 | `1`~`7` 항목 7개 생성 |
| 같은 사람이 5번 연속 클릭 | 5표 모두 반영 (중복 체크 없음이 의도된 동작) |
| 비공개 상태 | 투표 페이지에 숫자 미표시, 관리자 페이지는 정상 표시 |
| 공개 토글 | 다른 기기 투표 페이지에 숫자가 새로고침 없이 등장 |
| 투표 진행 중 항목 이름 수정 | 해당 항목 표가 유지됨 (id 기반) |
| 투표 진행 중 항목 삭제 | 해당 항목만 사라지고 나머지 표는 유지 |
| 데이터 초기화 | 모든 기기에서 즉시 0으로 |
| 3대 동시 투표 | 표 유실 없음 (`increment` 원자성) |
| 오프라인 상태에서 투표 | 오류 배너 표시, 복구 시 자동 재연결 |

---

## 7. 확장 여지 (지금은 구현 안 함)

필요해지면 추가할 것들. 지금 구조에서 어디를 건드리면 되는지만 적어둔다.

- **중복 투표 방지** — `store.js`의 `castVote()`에 localStorage 기록 또는 Firebase Anonymous Auth uid 체크 추가
- **관리자 보호** — `admin/index.html` 진입 시 비밀번호 게이트 + 보안 규칙을 인증 기반으로 전환
- **여러 투표 동시 운영** — `polls/current` 고정 대신 `polls/{pollId}`, URL 쿼리로 선택
- **결과 CSV 내보내기** — 관리자 페이지에 버튼 추가
- **대규모 트래픽** — 항목별 문서 분리 또는 분산 카운터 샤딩으로 전환 (2절 3번)

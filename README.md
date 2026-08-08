# vote

GitHub Pages + Firebase Firestore 기반 실시간 무기명 투표 페이지.
빌드 과정 없는 바닐라 HTML/CSS/JS. 설계 배경과 제약은 [plan.md](./plan.md) 참고.

- 투표 페이지 — `https://<username>.github.io/vote/` · 로그인 불필요
- 관리자 페이지 — `https://<username>.github.io/vote/admin/` · Google 로그인 필요

---

## 보안 모델

관리자 URL이 노출돼도 **남이 표를 지우거나 항목을 바꿀 수 없습니다.** 보안 규칙이 관리자 UID로 쓰기를 잠급니다.

투표자는 로그인하지 않습니다. 대신 규칙이 "카운터를 정확히 1 올리는 것"만 허용합니다.

```
allow update: if request.resource.data.diff(resource.data).affectedKeys().hasOnly(['n'])
              && request.resource.data.n == resource.data.n + 1;
```

`request.resource.data`는 쓰기가 적용된 **후의** 상태이므로, 클라이언트가 `increment(1)`을 보내든 숫자를 직접 써넣든 결과값이 검증됩니다. 덮어쓰기·0으로 리셋·임의 값 설정·다른 필드 추가가 전부 거부됩니다.

관리자 페이지는 **관리자 계정이 아니면 내용 자체가 보이지 않습니다.** Google 로그인만 한 다른 계정에는 집계·편집·초기화 화면이 나오지 않고 "관리자 계정이 아닙니다" 안내만 뜹니다.

관리자인지는 화면이 직접 판단하지 않고 서버에 물어봅니다. 관리자만 읽을 수 있는 경로(`system/adminCheck`)를 한 번 읽어보고, 성공하면 관리자입니다. 문서를 만들어 둘 필요는 없습니다 — 없는 문서를 읽어도 규칙은 평가되기 때문입니다. 덕분에 관리자 UID는 보안 규칙 한 곳에만 있으면 됩니다.

```
match /system/adminCheck {
  allow read: if isAdmin();
  allow write: if false;
}
```

**남아 있는 한계 세 가지**

- **연타는 막지 않습니다.** 무기명 + 중복 체크 없음이 요구사항이라, 스크립트로 표를 부풀리는 것은 여전히 가능합니다. 막으려면 투표자도 익명 로그인시키고 uid별 투표 기록 문서를 둬야 합니다.
- **"결과 비공개"는 화면 표시 수준입니다.** 카운터가 읽기 공개라 개발자도구로는 볼 수 있습니다.
- **관리자 페이지의 가리기도 화면 표시 수준입니다.** 위와 같은 이유로, 투표 페이지가 로그인 없이 읽어야 하는 데이터라 개발자도구로 직접 조회하는 것까지는 막지 못합니다.

---

## 설정

### 1. Firebase 프로젝트 만들기

1. [Firebase 콘솔](https://console.firebase.google.com/)에서 프로젝트 생성
2. **빌드 → Firestore Database → 데이터베이스 만들기** (위치는 `asia-northeast3` 등 가까운 곳)
3. **프로젝트 설정 → 내 앱 → 웹 앱(`</>`) 추가** → 나오는 `firebaseConfig` 값 복사

### 2. Google 로그인 켜기

1. **빌드 → Authentication → 시작하기 → Google** 사용 설정, 프로젝트 지원 이메일 선택
2. **Authentication → Settings → 승인된 도메인**에 `<username>.github.io` 추가
   (`localhost`는 기본으로 들어 있어 로컬 테스트는 바로 됩니다)

### 3. 설정값 붙여넣기

`js/firebase-config.js`의 자리표시자를 복사한 값으로 교체합니다.

```js
export const firebaseConfig = {
  apiKey: "AIza...",
  authDomain: "my-vote.firebaseapp.com",
  projectId: "my-vote",
  storageBucket: "my-vote.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef",
};
```

이 값들은 브라우저에 노출되는 것이 정상입니다(비밀 키가 아닙니다). 실제 접근 제어는 보안 규칙이 담당합니다.

설정 전에 페이지를 열면 상단에 빨간 배너로 안내가 뜨고, 나머지 UI는 정상적으로 렌더됩니다.

### 4. 관리자 UID 알아내기

관리자 페이지(`/admin/`)를 열고 **Google로 로그인**하면 화면에 본인 UID가 표시됩니다. **복사** 버튼으로 가져옵니다.
(Firebase 콘솔 → Authentication → Users에서도 확인할 수 있습니다.)

로그인 자체는 Firestore 규칙과 무관하게 동작하므로, 규칙을 잠그기 전에 먼저 로그인해서 UID를 얻으면 됩니다.
이 단계에서는 아직 관리자가 아니라 "관리자 계정이 아닙니다"가 뜨는 것이 정상입니다. UID 상자는 그 상태에서도 보입니다.

### 5. 보안 규칙 게시

[`firestore.rules`](./firestore.rules)의 `PASTE_ADMIN_UID`를 4단계에서 얻은 UID로 바꾼 뒤,
Firestore → **규칙** 탭에 전체 내용을 붙여넣고 **게시**합니다. 게시한 뒤 관리자 페이지를 새로고침하면 집계·편집 화면이 나옵니다.

테스트 모드 기본 규칙은 30일 후 만료되므로 반드시 교체해야 합니다.

> 관리자 UID로 로그인했는데도 "관리자 계정이 아닙니다"가 뜬다면, 규칙에 `system/adminCheck` 블록이 빠졌거나 게시가 안 된 것입니다. `firestore.rules` 전체를 다시 붙여넣고 게시하세요.

### 6. GitHub Pages 배포

저장소 이름을 **`vote`** 로 만들어야 위의 URL 구조가 나옵니다.

```
Settings → Pages → Source: Deploy from a branch → main / (root)
```

`.nojekyll`이 저장소에 있어야 Jekyll이 파일을 건드리지 않습니다(이미 포함되어 있습니다).

---

## 사용법

1. `/vote/admin/` 접속 → Google 로그인
2. 투표 제목 입력
3. 프리셋 선택
   - **찬성 / 반대** — 두 항목 자동 생성
   - **숫자 옵션** — 전체 개수 N을 넣으면 `1` ~ `N` 생성 (1~200)
   - **자유 생성** — 빈 목록에서 직접 추가
4. 항목을 다듬고 **저장**
5. 참여자에게 `/vote/` 링크 공유
6. 결과를 보여줄 때 **결과 공개하기** — 모든 기기에 새로고침 없이 반영됩니다

### 알아둘 동작

- **중복 투표를 막지 않습니다.** 같은 사람이 여러 번 눌러도 모두 표로 들어갑니다(의도된 동작).
- **항목 이름을 바꿔도 표는 유지됩니다.** 항목은 라벨이 아니라 내부 id로 추적합니다.
- **항목을 삭제하면 그 항목의 표만 사라집니다.** 나머지는 그대로입니다.
- 초기화는 두 가지입니다 — *표만 0으로 리셋* / *투표 전체 삭제*. 둘 다 확인 대화상자를 거칩니다.
- 관리자 페이지에서 편집 중일 때 다른 사람이 저장하면, 화면이 덮어쓰지 않고 **서버 내용으로 되돌리기** 버튼이 뜹니다.
- 관리자 페이지의 **집계·편집·초기화는 관리자 계정에만 보입니다**. 다른 계정으로 Google 로그인해도 내용이 나오지 않고, 데이터 구독도 시작하지 않습니다. 다만 화면 표시를 가리는 것이라 Firestore 자체는 여전히 읽기 공개입니다(개발자도구로 직접 조회하면 보임).

---

## 로컬에서 실행

ES 모듈을 쓰므로 `file://`로 열면 동작하지 않습니다. 정적 서버가 필요합니다.

```bash
python -m http.server 8000
# 투표    http://localhost:8000/
# 관리자  http://localhost:8000/admin/
```

---

## 구조

```
index.html              투표 페이지
admin/index.html        관리자 페이지
css/style.css           공통 스타일 (다크 모드 대응)
js/firebase-config.js   Firebase 설정값 — 프로젝트별로 교체
js/store.js             데이터 계층 (Firestore·Auth 접근은 전부 여기)
js/vote.js              투표 페이지 로직
js/admin.js             관리자 페이지 로직
firestore.rules         보안 규칙 — 콘솔에 붙여넣을 원본
```

### 데이터 모델

```
polls/current                    설정 { title, options[], resultsPublic }  — 관리자만 쓰기
polls/current/counts/{optionId}  카운터 { n }                              — 누구나 +1만
system/adminCheck                (문서 없음) 관리자 확인용 읽기 경로       — 관리자만 읽기
```

카운터를 항목별 문서로 쪼갠 이유는 보안 규칙 때문입니다. 맵 안의 어떤 키가 얼마로 바뀌었는지는 규칙에서 알아낼 수 없어서(`affectedKeys()`가 돌려주는 Set은 값을 꺼낼 수 없습니다), 값 하나짜리 문서여야 `+1` 검증이 가능합니다. 덤으로 문서당 쓰기 한도(약 1회/초)가 항목 수만큼 늘어납니다.

백엔드를 바꾸거나 목(mock)으로 테스트하려면 `js/store.js`만 교체하면 됩니다.

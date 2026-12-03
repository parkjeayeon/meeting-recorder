# 화면 구조 — TypeScript + React

전환 완료(2026-11-13). `src/renderer/legacy/`는 삭제했다. `main.ts`가 `app/boot.ts`의 `startRenderer()`를 호출하고, `app/`이 상태·명령·화면을 엮는다.
그 뒤 남았던 두 가지 — 녹음 위 막대·회의 시작 창 마크업의 React 전환, E2E 시험의 Playwright 전환 — 도 끝났다(2026-11-14, [결정 68](decisions.md)). 아래 글에서 옛 시험 도구(`el.value = …`로 입력, 건수 48·46·7)를 말하는 곳은 전환 당시의 기록이다. 지금 시험은 [testing.md](testing.md).

pstack `architect`로 설계했다(2026-11-12): 같은 문제를 Opus·Codex가 따로 설계하고, Codex가 채점하고, 하나로 합쳤다. 계획 전체는 [react-migration.md](react-migration.md), 결정은 [결정 61](decisions.md).

## 전환 배경
화면(`src/renderer`)은 4,655줄짜리 `app.js` 하나에 모듈 전역 상태와 IPC 구독 16개, 직접 만든 라우터가 모여 있었다. 동작을 유지하며 TypeScript + React로 나눴다. 지켜야 할 것:
- 시험(화면 48·기능 46·흐름 7)은 단언을 고치지 않고 통과. 시험은 `src/renderer/index.html`을 직접 띄우고, 글자·역할·aria와 **클래스 약 70개**(`.add-row input` 등)로 찾는다.
- 가짜 API(`stub-preload.js`)·점검은 `src/preload.js`의 두 칸 들여쓴 `이름:` 줄을 읽어 함수 목록을 만든다.
- preload의 `on…` 구독은 해제 함수를 돌려주지 않는다 — React 효과에서 구독하면 화면을 열 때마다 쌓인다. 가짜 API의 `onMeetingChanged`는 마지막 콜백 하나만 쥔다.
- 시험은 `el.value = …` + `input` 이벤트로 입력한다 — 값을 쥐는(controlled) React 입력칸은 이걸 놓친다.
- 루트에 `vite.config.*`를 두면 vitest가 그 설정을 집어 `src/core` 시험을 놓친다.

## 쓰는 쪽에서 본 모습
```sh
pnpm start                 # build:fn + build:ts + build:renderer + electron .
pnpm run dev               # 화면을 지켜보며 다시 묶고(개발 모드) 앱을 띄움 — 고친 뒤 창에서 ⌘R
pnpm run build:renderer    # vite build -c vite.renderer.config.mts → lib/renderer/main.js, main.css, assets/
pnpm run test:e2e | test:screens | verify:journeys | dist     # 화면을 먼저 묶고 시험 (Playwright)
pnpm run typecheck         # 코어 + 화면(tsconfig.renderer) + preload(tsconfig.preload) + 경계 검사
```
화면 등록 (예: 사전) — `app/pages.ts`의 경로 표와 그 화면이 읽는 상태의 창구:
```ts
import { reactPage } from '../shared/page-host/index.tsx';
const routes = { …, dictionary: { title: '사전', mount: () => reactPage(DictionaryPage, { model: vocabulary }) }, … };
```
```tsx
// pages/dictionary/ui.tsx — 상태는 주인이 준 model로만 읽고 바꾼다. 입력칸은 uncontrolled, 시험이 찾는 클래스는 그대로
const words = useSyncExternalStore(model.subscribe, model.getSnapshot);
<div className="page"><div className="add-row"><input ref={input} placeholder="단어나 이름 (예: PJY, Whisper, 김신우)" onKeyDown={…} /></div></div>
```
API 타입: `src/preload.js`에 함수를 더하면 그것만 고친다. 화면 TS의 `window.recorderApi` 타입은 그 객체에서 끌어낸다.

## 구조
- **문서 하나, 묶음 하나.** 앱·시험·설치본 모두 `src/renderer/index.html`을 띄우고, 이 문서가 `../../lib/renderer/main.css`·`main.js`를 정해진 이름으로 불러온다(전에 `lib/core`를 불러오던 방식 그대로). 문서 주소가 같으니 `localStorage`·오디오 워크릿 상대 경로(`recorder-worklet.js`)·CSP가 그대로이고, 시험 파일은 손대지 않았다. `main.js`도 그대로.
- **개발 서버(HMR)는 쓰지 않는다.** `vite build --watch` + 창 새로 고침. 개발·시험·설치본이 한 경로. 자동 새로 고침은 하지 않는다(녹음 중일 수 있다).
- **조립과 시작은 `app/`.** `app/boot.ts`가 상태·구독·화면을 만들고 시작 순서를 관리한다. `app/pages.ts`·`app/meeting.ts`·`app/session.ts`가 창구·명령·회의 페이지 의존성·세션 상태를 맡는다. `legacy/`는 삭제했다.
- **API 타입의 원천은 preload 하나.** `const recorderApi = {…}` + `/** @typedef {typeof recorderApi} RecorderApi */` → `shared/api`가 `import('../../../preload.js').RecorderApi`로 끌어낸다(`Window.recorderApi` 선언 포함). 없는 함수를 부르면 타입 오류. 인자·결과 모양은 아직 any/unknown — 화면에서 처음 쓸 때 그 함수에 JSDoc으로 적는다.
- **상태와 구독은 주인에게.** 기록 목록은 `app/history.ts`, 설정·엔진·계정은 `entities/settings`, 문제 알림은 `entities/issue`, 질문은 `features/ask`가 맡는다. 화면은 읽기 창구와 명령을 받는다.
- **이음새 `reactPage`** (`shared/page-host`): 첫 그리기 동기(flushSync), `display: contents` 껍데기라 `#view` 아래 상자 구조가 같음, `update()`는 같은 뿌리를 다시 그려 입력·포커스 유지, `leave()` 한 번만, `reload`는 넘겨줄 때만.
- **경계 검사** (`scripts/dev/check-boundaries.js`, typecheck·dist): ① FSD 층 순서(app > pages > widgets > features > entities > shared), 같은 층 다른 조각 금지 ② 다른 조각은 `index`로만 ③ `node:`·Electron 금지, 화면 밖은 `src/core` 순수 모듈과 preload 타입만 ④ 문자열이 아닌 동적 import 금지.
- **스타일은 한 파일, 화면마다 `@scope`** ([결정 75](decisions.md)): `style.css` 하나에 화면별로 `@scope (뿌리) { … }` 묶음을 둔다 — 홈 `.page.home`, 회의 목록 `.page.wide`, 회의 탭 본문 `#meeting-tabpanel`, 채팅 `.chat`, 재생 막대 `.player`, 설정 `.settings`, 처음 설정 `.onboard`, ⌘K `.palette`, 녹음 시트 `.sheet`, 위쪽 녹음 알약 `.topbar`, 질문 창 `.ask-root`. 클래스 이름은 그대로라 시험·HTML 비교는 그대로다. 클래스를 새로 만들면 그 화면 묶음 안에 넣고, 여러 화면이 같이 쓸 때만 밖(전역)에 둔다. body에 따로 붙는 것(용어 카드·알림·확인 창·설명 풍선)은 뿌리 밖이라 전역이다. `@scope` 안 선택자에 뿌리 자신은 못 쓴다(뿌리 아래만 본다 — `.page.home .num` 같은 규칙은 밖에). 안 규칙은 특이성이 같으면 밖 규칙을 순서와 상관없이 이기므로, 화면 클래스를 덮는 규칙(밖의 `@media` 안 것 포함)도 같은 묶음에 넣는다. `node scripts/dev/check-css-scope.js`(typecheck)가 같은 이름이 묶음 안팎이나 두 묶음에 나오면 막는다 — 일부러 같이 쓰는 이름은 파일 머리의 '공유 클래스' 주석에.
- **코어는 원본에서.** 화면이 `../../core/*.mts`를 바로 가져오고 Vite가 묶는다(`lib/core`는 본체·명령줄 도구용).
- **설치본**: `lib/**`(묶음 포함)는 그대로 들어가고, 화면 원본(`*.ts(x)`, `style.css`, `fonts/`)은 뺀다. `index.html`·`recorder-worklet.js`는 들어간다.

## 회의 페이지 주인 — 역할 모듈 (2026-11-21, [결정 77](decisions.md))
`pages/meeting/controller.ts`의 `meetingPage(id, deps)`는 엮기만 한다(약 100줄): 맥락(`PageCtx`, `state.ts`) 하나를 만들고, 역할마다 `createX(ctx, 고른 다른 역할)`로 만들고, 그리기·문서 키·떠날 때 치우기를 잇는다. 역할 팩토리는 만들 때 아무것도 하지 않는다 — 문서·창에 붙이는 것은 `meetingPage`가 옛 차례 그대로 한다.
- `paint.ts` 그리기(view·version·그린 페이지·`focusWant`·한글 조합 중 미룬 그리기) · `view.ts` `draw()`(머리·탭·본문 값 모으기)와 탭 고르기 명령·상태가 바뀐 경우에만 다시 그리기
- `review.ts` 확인 필요 명령과 탭 상태(고른 항목·고쳐 쓴 말·직접 고르는 구간·보기·직접 추가 입력칸) · `review-chat.ts` 확인 필요 채팅·구간 다시 받아쓰기 · `chats.ts` 채팅 자리(열린 채팅 하나·연 버튼·닫기)
- `flows.ts` 흐름도 명령·흐름도 채팅·그림 폭·창 크기 · `terms.ts` 용어 카드·용어 칸·'설명 추가' · `actions.ts` · `minutes-doc.ts` 회의록 본문 값 · `script.ts` 스크립트·화자·이름 바꾸기 · `menu.ts` 머리 메뉴·상태 카드·압축
- `find.ts` ⌘F 막대 · `keys.ts` 문서 키(⌘F·⌘G·Escape·스페이스)

상태는 주인 역할 안에 든다. 여러 역할이 쓰는 것만 맥락의 이름 붙은 함수로: 보일 탭(`ctx.tab`·`ctx.setTab` — `meetingPage`가 든다), 다음 그리기의 포커스(`ctx.wantFocus` → paint), 쓰던 글(`ctx.drafts` — 확인 필요 카드 칸·채팅 제안 칸·그릴 흐름 칸이 같이), `ctx.draw`·`ctx.refreshDoc`. 다른 역할의 상태는 그 역할의 좁은 명령으로만 본다 — 채팅이 열렸나·기다리는 중인가(`chats`), 찾기 막대·용어 카드가 열렸나(`find.isOpen`·`terms.cardOpen`, Escape 차례), 직접 추가 입력칸에 글 넣기(`review.startAdd`). 다시 그리기는 그대로 안을 통째로 새로 만들기다 — 다시 그려도 남아야 하는 것은 주인 쪽(역할) 상태에 둔다.

같은 방식으로 설정 창과 처음 설정의 주인도 나눴다(2026-11-21). 둘 다 `features/configuration` 안에서 폴더마다 `state.ts`(맥락)·`controller.ts`(엮기만)·역할 파일.
- **설정 창** `settings/controller.ts`의 `mountSettings(deps)`(약 55줄)는 맥락(`SettingsCtx`: api·설정 store·문제 알림·알림·대화상자·`openSettings`)을 만들고 칸마다 `createX(ctx, 고른 다른 칸)`. 역할은 창의 칸 일곱 + 틀·상태: `dialog.ts` 창 틀(탭·열기·닫기, 칸을 열 때 그 칸만 새로 읽기, '다시 보기') · `status.ts` 음성 인식 엔진 줄과 왼쪽 아래 음성 인식·다듬기 표시(문제 알림 engine·cleanup) · `dictation.ts` 받아쓰기(켜기·언어·마이크 장치·녹음 폴더) · `cleanup.ts` 다듬기(켜기·계정 고르기·남은 사용량 — 사용량 값·읽는 중·영역은 여기만) · `meeting.ts` 회의(녹취 언어·회의록·화자 구분 줄과 표시·hf 알림·화상 회의 소리) · `phone.ts` 폰 녹음(받을 폴더 고르기·열기·선택 해제, 지켜보기·회의록 저장 스위치 — 값만 저장, 결정 84. 지켜보기 상태 한 줄 — 본체 알림 `onInboxStatus`는 이 칸의 `wire()`가 한 번만 구독하고, 지켜보기를 막 켰을 때만 `inboxStatus`로 한 번 읽는다, 결정 85) · `setup.ts` 엔진 설치(목록·점·설치가 돌던 중인지·`setupListeners`) · `accounts.ts` 계정·토큰 · `permissions.ts` 권한(3초 확인·본체 알림). 칸 팩토리는 그릴 영역(React 뿌리)만 만들고 붙이지 않는다. 설정 store 구독은 `mountSettings`에 **하나만** 두고 종류마다 칸을 옛 차례로 부른다(settings: 회의 → 받아쓰기 → 폰 녹음 → 다듬기 → 엔진 줄 → 왼쪽 아래 다듬기 — 문제 알림 hf → engine → cleanup 차례가 그대로). 본체·브라우저 알림도 `mountSettings`가 옛 차례로 붙인다: 설정·엔진(`connect`) → 장치 바뀜 → 권한 3초·권한 바뀜 → 설치. 칸끼리는 좁은 명령만: 화상 회의 소리 → `permissions.render`, 창 틀 → 권한·엔진·사용량·계정 그리기, 모두 → `ctx.openSettings`.
- **처음 설정** `onboarding/controller.ts`의 `startOnboarding(ctx, saved)`(약 40줄)는 `flow.ts`(지금 단계·떠날 때 정리할 것·밀려났는지의 주인: 다음·뒤로·저장·타이머·화면 틀)를 만들고, 단계 표(`VIEWS`)로 단계 모듈을 부른다. 단계마다 한 파일(`welcome`·`permissions`·`token`·`engine`·`account`·`mic`·`fnkey`·`practice`·`done`)이고, 단계 모듈은 팩토리가 아니라 **단계에 들어올 때 불리는 함수**다 — 그 단계의 상태(권한 상태·설치 목록·마이크 스트림·눌렀는지 …)는 그 호출의 지역 변수라 단계를 떠나면 버려지고, 타이머·구독·마이크 닫기는 `ctx.every`·`ctx.later`·`ctx.onLeave`로 flow에 맡겨 떠날 때 정리된다. 단계가 같이 쓰는 것은 `StepCtx`의 이름 붙은 함수로만: 지금 단계(`stepId` — 늦게 온 확인·구독이 아직 그 단계인지), 그림 세대(`instance`), `frame`·`next`·`finish`. 그림 세대와 하던 처음 설정(`stepInstance`·`stopRunning`)은 `startOnboarding` 한 번보다 오래 살아야 해서('다시 보기'로 새로 시작) `controller.ts`의 모듈 변수로 남겼다(회의 페이지의 `audioFor`와 같은 까닭).

## 초기 설계 결정 (2026-11-12)
- **기준: Codex 안.** API 타입을 preload 객체에서 끌어내 두 번째 목록이 없고(Opus 안은 99개짜리 `preload-api.d.ts`를 따로 두고 타입 검사로 묶었다), 1단계 동안 옛 코드가 상태 주인이라 첫 화면 옮기기가 작다(Opus 안은 사전 화면을 옮기면서 설정 상태를 통째로 옮겨 옛 코드 약 25곳을 고친다). 교차 심사(Codex)도 이 안을 골랐다(21 : 18) — 심사자가 작성자와 같은 계열이라 근거를 따로 확인했다.
- **Opus 안에서 옮겨 붙임:** ① 화면 문서를 그대로 두고 묶음만 불러오기(Codex 안은 `lib/renderer/index.html`로 옮겨 시험의 여는 코드를 고치고 `localStorage` 유지가 불확실했다) ② 설정 이름 `vite.renderer.config.mts`(Codex 안의 루트 `vite.config.mts`는 vitest를 깨뜨린다) ③ 시험하는 묶음 = 설치하는 묶음(`dist`가 한 번 묶어 둘 다 씀) ④ uncontrolled 입력칸·시험이 찾는 클래스 유지라는 함정 기록 ⑤ `check-handlers.js`를 하위 폴더·.ts(x)까지(안 그러면 옮긴 `app.js`를 조용히 안 본다).
- **버린 것:** Opus 안의 IPC 다리(모든 `on…`을 한 곳에서 받아 나눠 줌, 해제 가능)와 상태를 첫 화면에서 최종 주인으로 옮기기 — 방향은 맞지만 1단계에 16개 구독을 모두 바꾸는 위험이 크다. 상태를 옮기는 화면에서 그 구독부터 옮긴다. Codex 안의 시험마다 따로 묶는 임시 빌드 — 시험하는 묶음과 설치 묶음이 달라진다. 두 안 모두의 "빌드가 바뀌면 자동 새로 고침" — 녹음을 끊을 수 있다.

## 감수한 것
- 고친 뒤 바로 반영(HMR)이 없는 대신 경로가 하나다(개발·시험·설치본). 필요해지면 개발 전용으로 약 30줄이면 붙는다.
- 시험 전에 화면을 묶는다(`pnpm run test:*`가 묶음). 시험 스크립트를 `electron …`으로 바로 돌리면 이미 있는 묶음을 쓴다 — 오래됐으면 `doctor.js`가 알려 주고, 없으면 가짜 API가 크게 알린다(자동으로 묶지는 않음).
- API 함수의 인자·결과 타입은 처음엔 any/unknown. 99개를 미리 지어내지 않고 쓰는 곳이 생길 때 적는다. 인자 개수도 그때부터 검사된다.
- 옮긴 화면도 시험이 찾는 클래스 이름을 그대로 둔다. 스타일은 파일을 나누지 않고 화면마다 `@scope`로 묶었다(2026-11-21, 결정 75).
- 묶음을 줄이지 않는다(minify 끔) — 오류 위치를 읽을 수 있게.
- 회의 페이지는 다시 그리기 = 안을 통째로 새로 만들기(`<Page key={version}>`)라 포커스·커서가 풀린다. 주인의 그리기 역할(`pages/meeting/paint.ts`)이 그리기 전후로 열쇠(`data-focus`)를 보고 되돌린다(`shared/ui`의 `focusMark`·`restoreFocus`, 주인이 정한 곳은 `focusWant`로 먼저). 회의 페이지에 포커스를 받는 칸을 새로 만들면 열쇠를 달고, 쓰던 글을 주인이 들게 한다 — 안 그러면 상관없는 다시 그리기에 쓰던 글과 포커스가 날아간다. 포커스를 옮기려고 타이머(`setTimeout`·`requestAnimationFrame`)를 쓰지 않는다: 늦게 와서 그사이 사용자가 옮겨 간 칸을 빼앗는다.

## 버린 대안
- **Vite 개발 서버 + HMR** (`loadURL`): 출처가 둘(별도 `localStorage`), 개발용 CSP(ws·inline), `main.js` 분기, 시험 5곳의 여는 코드 수정, 시험이 안 도는 개발 경로. 겉은 빠르지만 창이 코드를 받는 길이 늘어난다.
- **preload를 스키마에서 만들어 내기**: 샌드박스 preload는 로컬 파일을 require할 수 없어 preload를 묶어야 하고, 가짜 API·점검의 함수 목록 읽기를 다시 짜야 한다.
- **React 뿌리 하나 + 옛 칸에 포털**: 첫날부터 React가 라우팅·트리를 가져야 해 마지막 단계의 재작성을 1단계로 당겨 온다.

## 열린 질문과 위험
- 화면 코드의 `clock()`은 음수 초를 0으로 막고 코어의 `clock()`은 안 막는다 — 동작을 유지해 두 계산을 그대로 뒀다.
- E2E 시험의 고정 대기(600~1,500ms)는 Playwright 전환 때 대부분 자동 대기(`expect`·`expect.poll`)로 바꿨다. `waitForTimeout`이 `e2e/`에 7곳 남아 있다.
- 오디오 워크릿·`rec://` 재생·글꼴이 설치본(asar)에서 그대로인지는 설치해서 확인한다(묶음은 `lib/`로 들어간다).

## 전환 기록 (완료)
- 첫 화면(사전)은 옮겼다(2026-11-12): `pages/dictionary` + `entities/vocabulary`(주인이 준 read·save, settings가 바뀌면 주인이 `changed()`) + `shared/ui`의 `Icon`. 옛 `pageDictionary`와 단어 나누기 코드는 지웠다(`vocabWords`는 창구를 읽음).
- 통계도 옮겼다(2026-11-12): 읽기 창구 `shared/lib`의 `createSource(read, deps)` — 주인의 값 참조가 그대로면 같은 스냅샷. 표시 함수·받아쓰기 요약은 옛 코드와 한 벌.
- 홈도 옮겼다(2026-11-12): 창구가 읽는 주인의 값 중 제자리에서 바뀌던 것(`issues` Map, `openRaw` Set)은 바뀔 때 알아채게 했다 — `issuesRev` 번호, `openRaw`는 바꿀 때 새 Set. 홈의 버튼은 주인이 준 명령(`homeActions`)만 부르고 API·알림(toast)은 주인 쪽에 둔다.
- 받아쓰기도 옮겼다(2026-11-12): 본체에서 받는 목록은 화면 상태(주인 없음 — 그 화면만 쓴다), 기록이 바뀐 것은 창구의 `version`으로 안다. 옮기며 밟은 함정:
  - **거품이 안 오르는 이벤트**: 시험은 `new Event('input')`(bubbles 없음)을 보낸다. React는 문서 뿌리에서 이벤트를 받으므로 `onInput`·`onChange`가 못 받는다 → 입력칸에 직접 `addEventListener`(`SearchBox`). 사전 입력칸은 Enter 키(진짜 키, 거품 오름)라 괜찮았다.
  - **체크 상자 `checked`**: React는 HTML 속성(`checked=""`)도 남긴다. 옛 화면처럼 속성(property)만 쓰려고 ref로 둔다.
  - **옛 `h()`는 `false` 값을 건너뛴다**: `spellcheck: false`가 한 번도 적용되지 않았다(known-issues). 옮길 때 옛 HTML과 비교해야 이런 것이 보인다.
- 회의 목록도 옮겼다(2026-11-12):
  - 옛 코드가 화면 객체의 메서드(`current.setFilter`·`current.filter()`)를 부르던 상태는 주인의 상태로 올렸다(`meetFilter`). React 화면은 메서드를 내놓지 않는다.
  - 당시 질문 탭 본문은 주인이 만든 DOM을 넣었다. 이후 `features/ask`의 `AskTab`으로 옮겼다.
  - 화면을 재고 움직이는 코드(스크롤 감시)는 React가 그린 뒤(레이아웃 효과)에 붙이고 다시 그릴 때마다 떼고 붙인다 — 옛 화면이 그릴 때마다 새로 붙이던 것과 같다. 그 코드가 쓰는 표시(`.pill`)는 React가 그린다.
  - 가져오기만 해도 창 API(`matchMedia`)를 부르던 코드는 쓸 때 읽게 바꿨다(단위 시험이 가져올 수 있게).
- 질문으로 찾기도 옮겼다(2026-11-12) — **처음으로 상태 한 칸을 옛 코드에서 꺼냈다**(결정 63): `features/ask/store.ts`가 질문 상태의 쓰기 전부와 IPC 구독(`onAsk`)을 든다. 옛 코드는 만들 때 `viewing`·`openTab`·`notifyError`를 넘기고, 회의 목록 창구는 store의 `jobs` 참조를 deps로 둔다.
  - 옛 화면은 1초마다 `[data-ask-time]` 글자를 직접 바꿨다 → 찾는 중인 질문의 시간 칸(`LiveSecs`)이 저마다 1초 시계를 돈다.
  - 옛 화면의 `opening`(질문 창이 열리는 움직임)은 창을 다시 그릴 때까지 남았다 → store가 같은 규칙(질문을 고쳐 쓰거나 범위를 바꾸는 건 다시 그리기가 아님)으로 든다. 한 프레임 뒤 지우면 움직임이 끊긴다.
  - FSD 층 때문에 기능(features/ask)이 쓰는 회의 장부는 `entities/meeting`, 스크롤 감시는 `shared/ui`로.
- 회의 페이지는 세 단계로 나눠 옮겼다(react-migration.md): 계산 → 잎 부품 → 껍데기. 용어·액션은 옮겼다(2026-11-12):
  - 잎 부품은 옛 페이지가 만든 뿌리 안에 그린다(`createIslands`: 뿌리마다 React 뿌리, 옛 `draw()`가 다시 그릴 때 모두 내림). 부품이 옛 페이지를 다시 그리게 하는 명령은 한 박자 뒤에 부른다 — 누른 부품의 뿌리를 그 처리 중에 내리지 않게.
  - 용어 카드는 '고치기'·'취소' 때 옛 화면처럼 새로 연다. 같은 카드 안에서 모드만 바꾸면 잴 때의 폭이 달라 자리가 2~3px 어긋났다.
  흐름도도 옮겼다(2026-11-12): 자리 계산은 순수 함수(글자 폭 재기는 받는다)라 화면 없이 시험한다. 오래 걸리는 작업 버튼은 `shared/ui`의 `JobButton`(액션·흐름도가 같이 씀).
  확인 필요도 옮겼다(2026-11-12). 옮기며 정한 규칙:
  - **입력칸의 이벤트는 모두 요소에 직접**(`useNativeEvent`, 글자 칸은 `shared/ui`의 `Field`): 시험·캡처 도구가 `input`뿐 아니라 `keydown`(Enter)도 거품 없이 보낸다. React의 `onKeyDown`은 문서 뿌리에서 받아 놓친다 — 캡처에서 채팅을 보내지 못해 뒤 화면 12장이 달라진 것으로 알았다.
  - **시험이 화면 요소를 앱 밖으로 돌려받지 않게**: React가 만든 요소는 함수가 든 내부 값이 붙어 Electron이 넘기지 못한다(옛 요소는 빈 값으로 넘어왔다). 기능 시험 한 줄을 고쳤다(결정 64).
  재생 막대·스크립트·화자도 옮겼다(2026-11-12): 재생 상태는 audio 요소의 소식을 구독하는 store(`createPlayback`) — 막대와 스크립트가 같이 읽는다. 옛 화면이 다시 그리지 않고 하던 일(이름 바꾸기 입력칸으로 바꾸기)은 부품 안 상태로 둔다(옛 페이지를 다시 그리면 동작이 달라진다).
  회의록 본문도 옮겼다(2026-11-12): 흐름도·액션·용어 기능을 묶어 그리므로 위젯(`widgets/meeting-minutes`). 이 안의 부품은 이제 섬이 아니라 보통 자식이라 뿌리 요소(div.flows·div.flow-row·section.glossary)를 위젯이 그린다.
  3단계 a(2026-11-12): 회의 페이지 전체를 React가 그리고 옛 `pageMeeting`은 view를 만드는 주인. `reactPage`가 `update`·`leave` 훅을 받게 했다(옛 페이지는 상태가 바뀐 경우에만 다시 그린다). 주인의 draw는 `commit`(flushSync)으로 바로 그려 둔다 — 뒤이어 ⌘F가 새 본문에서 다시 찾는다.
  3단계 b(2026-11-12): 주인을 `pages/meeting/controller.ts`(`meetingPage(id, deps)`)로 옮기고 `pageMeeting` 삭제. 앱 전체의 것(기록 목록·문서 캐시·알림·확인 창·라우터·재생·작업 목록)은 `MeetingDeps`로 받는다. 지금은 `app/meeting.ts`가 deps를 채운다. React 밖에서 만드는 작은 요소(⌘F 막대, body에 붙는 카드의 뿌리)는 옛 `h()`와 같은 규칙의 `el()`(`pages/meeting/dom.ts`)로 — 속성이 같게 나온다.
  설정·처음 설정(2026-11-13, 결정 65): 알림·확인 창·툴팁·로컬 저장은 `shared/ui`·`shared/lib`, 문제 알림은 `entities/issue`(`createIssueStore`), 저장된 설정·엔진 상태·다듬기 계정은 `entities/settings`(`createSettingsStore`, 구독자가 바뀐 종류 'settings'·'engine'·'providers'를 받아 옛 그리기 자리에서 그린다). 설정 창의 주인은 `features/configuration`(`mountSettings`). 아래 단계에서 마크업도 React로 옮겼다.
  설정 창(2026-11-13): React 뼈대(`SettingsDialogBody`, 한 번만 그림)와 다시 그리는 칸(`regions.tsx`, 그릴 때마다 세대 번호로 새로), 주인은 TS(`controller.ts`). 처음 설정은 TS 주인 + React(단계를 시작할 때만 새로, 다시 그릴 때마다 본문 스크롤·포커스를 옛 화면처럼 되돌림).
  앱 껍데기(완료, 2026-11-13): `app/` 층이 생겼다 — `app/history.ts`(기록 목록 주인), `app/router.ts`(경로 표 한 벌·뒤로·앞으로 순번). 녹음은 `features/recording`(`capture.ts` 녹음기, `controller.ts` 명령 줄·라이브 표시·회의 시작 창), 가져오기 창은 `features/import-meeting`. 조립과 시작 순서는 `app/boot.ts`로 옮기고 `legacy/`를 삭제했다. 녹음 위 막대·회의 시작 창 마크업은 `features/recording/ui.tsx`가 `mountRecording` 시작 때 동기로 그린다(index.html에는 빈 자리만).

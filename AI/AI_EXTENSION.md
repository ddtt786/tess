# 확장 — playentry.org 의 실행기를 tessvm 으로 바꾸기

`packages/extension` 은 크롬·파이어폭스 확장입니다. 작품 페이지
(`https://playentry.org/project/<id>`)에서 **엔트리 실행기 대신 tessvm 이 그 작품을
돌리게** 합니다. 만들기 화면(`/ws`)은 건드리지 않습니다 — 바뀌는 것은 실행기 하나뿐입니다.

```bash
pnpm build:extension        # dist 폴더와 tessvm-extension.zip 을 만든다
```

크롬: `chrome://extensions` → 개발자 모드 → 압축해제된 확장 프로그램을 로드 → `dist`.
파이어폭스: `about:debugging#/runtime/this-firefox` → 임시 부가 기능 로드 → **`tessvm-extension.zip`**.

파이어폭스에 폴더 대신 zip 을 주는 이유가 있습니다. 파일 선택창으로 `manifest.json` 을
고르면 샌드박스(플랫팩)에서는 **그 파일 하나만** 열람 권한이 붙어서, 옆에 있는 파일을
읽는 순간 `NS_ERROR_FILE_NOT_FOUND` 로 설치가 통째로 실패합니다. zip 은 파일 하나라
그 문제가 없습니다.

| 파일                        | 역할                                                    |
| --------------------------- | ------------------------------------------------------- |
| `manifest.json`             | MV3 매니페스트 (크롬·파이어폭스 공용)                   |
| `build.ts`                  | 타입만 지워 `dist` 를 만드는 빌드                       |
| `icons.ts`                  | 툴바 아이콘 PNG 생성기 (t 네모, 켜짐/꺼짐 두 벌)           |
| `pack.ts`                   | zip 작성기와 CRC-32 (아이콘도 같은 CRC 를 쓴다)          |
| `src/browser.ts`            | `browser`/`chrome` 두 이름을 하나로 맞춘 얇은 어댑터    |
| `src/content.ts`            | 격리 세계 — 엔트리 iframe 을 비우고 자리를 만든다       |
| `src/page/main.ts`          | 페이지 세계 진입점 — 자리를 찾아 실행기를 붙인다        |
| `src/page/entry-project.ts` | graphql 로 작품을 읽고 에셋 주소를 채운다               |
| `src/page/tess-project.ts`  | 작품을 Tess 로 되돌렸다가 다시 컴파일한다               |
| `src/page/player.ts`        | 실행기 화면 — 무대·조작줄·시작 화면·오류 줄             |
| `src/page/entry-bridge.ts`  | `$` 변수 공유 확장이 읽는 좁은 `window.Entry`           |
| `src/player.css`            | 실행기 스타일 (무대·조작줄·시작 화면·오류 줄)           |
| `src/popup/*`               | 툴바 설정 창 (실행기 단추 · 설정 · 저장된 데이터 관리)   |
| `src/background.ts`         | 작업자 — 작품이 저장한 값을 받아 적는다                 |
| `src/store-db.ts`           | 저장된 값의 자리 (Dexie · 확장 오리진의 IndexedDB) · 파일 내보내기·가져오기 |

## 1. 왜 페이지의 세계에서 도는가

tessvm 은 작품을 열 때 블록 트리를 자바스크립트 소스로 만들고 `new Function` 으로
컴파일합니다(AI_TESSVM.md 2장). MV3 확장 페이지의 CSP 는 `script-src 'self'` 라
`unsafe-eval` 이 없고, 파이어폭스는 샌드박스 페이지(`sandbox.pages`)를 지원하지 않습니다.
확장 자신의 문서 안에서는 JIT 이 아예 돌지 않습니다.

그래서 실행기는 **playentry.org 문서 그 자체**에서 돕니다.

- 페이지에 CSP 헤더도 `<meta http-equiv>` 도 없습니다 — `new Function` 과 블롭 워커
  (백그라운드 탭 틱)가 그대로 됩니다.
- 에셋(`/uploads/…`)이 **동일 출처**입니다. 충돌 마스크는 그림을 캔버스에 그린 뒤
  `getImageData` 로 알파를 읽으므로(AI_TESSVM.md 11장), 출처가 갈리면 캔버스가 오염되어
  판정이 통째로 죽습니다.
- graphql 의 csrf 토큰(`meta[name=csrf-token]`)과 쿠키가 그 문서의 것입니다.

격리 세계의 내용 스크립트는 `chrome.runtime.getURL('page/main.js')` 를 가리키는
`<script type="module">` 하나를 문서에 넣습니다. 모듈이므로 나머지 파일은 확장 주소를
기준으로 상대 경로로 따라 들어옵니다. 그 스크립트가 오지 못하면 빈 상자만 남으므로,
`onerror` 가 마운트 지점에 이유를 적습니다.

### 내용 스크립트만은 모듈이 아니다

`content_scripts` 에 적은 파일은 브라우저가 **클래식 스크립트**로 읽습니다. `import` 가
하나라도 있으면 `Cannot use import statement outside a module` 로 파싱 자체가 실패하고,
**그 파일의 어떤 줄도 실행되지 않습니다.** 오류가 눈에 잘 띄지 않아서 "확장을 켰는데
아무 일도 일어나지 않는다" 로만 나타납니다.

그래서 `build.ts` 는 내용 스크립트만 따로 다룹니다 — 임포트를 따라가 의존성부터 차례로
늘어놓고, `import`·`export` 문법을 지운 뒤 하나의 IIFE 로 이어 붙입니다. 붙인 결과는
`new Function` 으로 한 번 파싱해 봅니다. 남은 모듈 문법도, 두 파일이 같은 이름을 선언한
경우도 여기서 걸립니다. 페이지 쪽(`page/main.js`)과 팝업은 문서가 모듈로 불러오므로
그대로 둡니다.

## 2. 엔트리 실행기를 멈추는 자리

작품 페이지는 스스로 작품을 돌리지 않습니다. `/iframe/<id>` 를 여는 iframe 이 돌립니다.
그 iframe 이 뜨면 엔트리 실행기(`entry.min.js` 18MB 와 서드파티 묶음)를 통째로 받습니다.

내용 스크립트는 `document_start` 에서 `MutationObserver` 를 걸고, 주소에 `/iframe/` 이 든
프레임이 **붙는 순간**(또는 그 뒤에 `src` 가 채워지는 순간) 주소를 `about:blank` 로
바꿉니다. 항해가 시작되기 전에 바뀌므로 엔트리 쪽 요청은 한 건도 나가지 않습니다.

**지우지 않고 비웁니다.** 이유가 둘입니다.

1. 실행기의 크기를 정하는 것이 그 프레임입니다. 페이지의 규칙은
   `.래퍼 iframe { height: 495px }` 이고 뷰포트에 따라 `58vw`·`calc(53px + 56vw)` 로
   바뀝니다. 래퍼 자신의 높이는 auto 라, 프레임을 빼면 상자가 0 이 됩니다.
2. 그 노드는 페이지의 뷰 코드가 들고 있습니다. 없어진 노드를 지우려 하면 경로가 바뀔 때
   `removeChild` 가 터집니다.

그래서 프레임은 `visibility: hidden` 으로 자리만 지키고, 마운트 지점(`.tessvm-host`)을
`position: absolute; inset: 0` 으로 그 위에 겹칩니다(래퍼가 `static` 이면 인라인으로
`relative` 를 줍니다). 실제 페이지에서 재보면 엔트리의 상자와 **같은 자리·같은 크기**
(792×495)이고, 창 크기를 바꾸면 페이지의 원래 규칙을 그대로 따라갑니다.

끄면 `visibility` 와 원래 주소를 되돌려 놓습니다 — 그때부터는 엔트리 실행기가 뜹니다.

### 내용 스크립트가 붙는 범위

`matches` 는 `https://playentry.org/*` 전부입니다. 작품 페이지만 걸면 안 됩니다 —
playentry 는 Next.js 라, 목록에서 작품으로 들어갈 때 문서가 새로 뜨지 않아 내용 스크립트가
주입되지 않습니다. 대신 `/ws`(만들기)와 `/iframe/*` 은 `exclude_matches` 로 뺍니다.
찾는 것이 `/iframe/` 프레임이므로, 그 밖의 페이지에서는 관찰자만 돌고 아무 일도 없습니다.

## 3. 작품을 직접 읽어 온다

엔트리 실행기가 없으니 작품도 직접 가져와야 합니다.

```
POST /graphql/SELECT_PROJECT
csrf-token: <meta[name=csrf-token]>.content
{"query":"query SELECT_PROJECT($id: ID!, $groupId: ID){ project(id:$id, groupId:$groupId){ … } }",
 "variables":{"id":"<작품 id>","groupId":null}}
```

토큰 없이 보내면 `form tampered with` 로 막힙니다. 토큰은 `_csrf` 쿠키와 짝이라 같은
문서에서 보내야 맞습니다. 받는 필드는 tessvm 이 읽는 것만입니다 —
`speed·objects·variables·messages·functions·tables·scenes` 에 이름과 썸네일.

응답은 `project.json` 과 **사실상** 같습니다 — 다만 `.ent` 로 저장한 것과 모양이 다른
자리가 있습니다. 빈 `statements` 는 아예 빠지고, **함수 본문은 정의 블록 뒤에 이어 붙은
채로** 옵니다(AI_TESSVM.md 2장 '함수 본문은 두 가지 모양으로 온다'). 이 차이 때문에
`.ent` 로는 잘 돌던 작품이 확장에서만 함수가 전부 비어 돌던 일이 있었습니다.

### 돌리기 전에 Tess 를 지나간다

받은 작품은 **그대로 돌리지 않습니다.** `tessvm run` 이 `.ent` 를 열 때와 같은 길을
지나갑니다(AI_TESSVM.md 1장).

```
graphql 응답 ──@tess/decompiler──▶ Tess 소스 ──@tess/compiler──▶ 엔트리 작품 ──▶ boot()
```

작품 데이터를 그대로 `Vm.load()` 에 넣어도 돌기는 합니다 — `Codegen` 이 블록 트리를
직접 읽으니까요. 그렇게 하면 확장만 **다른 길**이 되어, 컴파일러가 하는 정리
(엔트리에 없는 블록 만들어 내기, 값 블록 펴기, 치트로 쓰인 껍데기 블록 걷어내기)를
받지 못한 채 돕니다. 같은 작품이 `tessvm run` 에서는 되고 확장에서는 안 되는 차이가
거기서 생깁니다. 길을 하나로 두면 고칠 곳도 한 군데입니다.

**그대로 넘어가는 것은 파일 주소뿐입니다.** 되돌릴 때 `inline`·`sizes` 를 켜서

- 오브젝트를 조각 파일이 아니라 소스 안에 씁니다 — 브라우저에는 파일을 둘 곳이 없어
  `useobject` 가 가리킬 데가 없습니다,
- 모든 모양에 `size 가로 세로` 를, 소리에 `for 초` 를 적습니다 — 그림 파일을 열어
  재는 대신 소스에 적힌 값을 씁니다,
- 벡터는 `keepSvg` 로 원본 주소를 그대로 둡니다. 벡터와 래스터 중 무엇을 쓸지는 늘 그랬듯
  렌더러가 정합니다.

컴파일은 `assetUrls` 로 부릅니다. 모양·소리의 경로를 `temp/…` 로 새로 만들지 않고 적힌
주소를 그대로 `fileurl` 로 쓰고, `.svg` 옆에는 확장자만 바꾼 `pngurl` 을 답니다. 블록
주석은 편집기용이라 `comments: new Map()` 으로 건너뜁니다.

작품 하나를 옮기는 데 큰 것은 1~4초쯤 걸리고 그동안 페이지의 스레드를
잡으므로, 안내 문구를 먼저 띄우고 한 프레임 쉰 뒤에 시작합니다.

이 구간이 길어지면 페이지 전체가 멈춥니다. 모양 3천여 개·graphql 응답 15MB 짜리 작품에서
의미 검사가 경고마다 소스를 처음부터 훑어 37초 동안 멈췄고, 줄 찾기표로 바꾼 뒤 1.3초가
됐습니다(AI_README.md '줄 번호를 세느라 느렸던 것'). 멈춤은 확장을 올린 헤드리스 크로미움에서
`setInterval` 50ms 박자가 300ms 넘게 밀린 구간을 모아 잽니다. 그림 받기(20초 남짓)는
비동기라 멈춤에 들어가지 않습니다. 옮기지 못한 블록은
`vm.unknownBlocks` 와 같은 줄에 같은 문구로 알립니다.

컴파일러가 만든 작품에는 `id` 가 없으므로 원래 작품 id 를 붙여 줍니다.

### 공유 · 실시간 변수는 사이트의 것이다

`boot` 에 `store: null` 을 넘깁니다. 로컬 실행기는 서버가 없어서 브라우저 저장소에
값을 담아 두지만(AI_TESSVM.md 12장), playentry 에서는 그 값이 사이트의 것입니다.
엔트리도 `isCloud` 변수는 그 자리에서만 읽고 쓰고 작품과 함께 저장될 뿐, 보는 사람이
바꾼 값을 서버로 보내지 않습니다. 여기서 따로 담아 두면 그 사람에게만 보이는 값이
생깁니다.

`isRealTime` 은 읽기도 쓰기도 서버에 물어야 합니다 — 엔트리는 `socket.io` 로
`<cvServer.url>` 의 `/cv` 에 붙어 `action` 으로 `set`·`append`·`insert`·`delete`·
`replace` 를 보냅니다. **그 서버 주소와 접속 토큰(`{url, query, type}`)은 entryjs 가
아니라 playentry 쪽이 `setServerInfo` 로 넘겨 주는 값**이라 여기서는 알 수 없습니다.
지금은 엔트리가 그 소켓에 붙지 못했을 때와 같은 자리에 있습니다 — `connect_error`
분기에서 엔트리도 작품이 들고 온 값으로 그 자리에서 돕니다.

### 실시간 변수 짝짓기 (`pairStoredVariables`)

작품은 decompile → compile 을 거치므로 tessvm 변수의 id 는 엔트리 id 와 다릅니다. 서버의
`welcome`·`action` 은 엔트리 id 로 오므로 `CloudClient` 에 엔트리 id ↔ tessvm id 표를 넘깁니다.

- 이 표는 **이름이 아니라 선언 순서**로 만듭니다. `(목록/변수, 이름)` 이 같은 공유·실시간 변수끼리
  엔트리 `variables` 순서와 빌드된 `variables` 순서대로 하나씩 짝짓습니다. decompile 은 전역
  선언을 엔트리 순서대로 쓰고 compile 은 선언 순서대로 만들므로 순서가 보존됩니다.
- 이름으로만 짝지으면 같은 이름이 여럿일 때 무너집니다. 「뉴온파: 비공식 모드」는 보이지 않는
  문자 이름(`\u200b\u200c\u200d\u200e\u200f\u202e`)의 실시간 변수가 22개였고, 엔트리 id 22개가
  tessvm 변수 하나로 몰렸습니다. 나머지 21개는 서버 값을 못 받아 경기 중 입장 시 관전이 열리지
  않았고, 반대로 쓰기는 모두 서버의 한 변수로 갔습니다.
- 확인: `test/extension-cloud.test.ts` 의 같은 이름 짝짓기 테스트, 그리고 실제 작품에서 엔트리
  69개 ↔ tessvm 69개가 1:1, 같은 이름 묶음의 저장값 순서가 그대로 맞는 것(페이지에서 읽기만 함).

### 실시간 변수 통신 (`CloudClient`, `VariableStore.change`)

엔트리(`entry.min.js` 의 `dmetList`·`dmetVariable`·`cloudVariable`)와 같은 규약을 따릅니다.

| 블록 | 보내는 `action` (`_id`·`id`·`variableType` 외) |
| --- | --- |
| 값 정하기·바꾸기 | `type:'set', value` |
| 리스트 추가 | `type:'append', data` |
| 리스트 넣기 | `type:'insert', index`(0부터)`, data, beforeKey`(그 자리에 있던 항목의 키, 끝이면 없음) |
| 리스트 지우기 | `key`(그 항목), `type:'delete', index` |
| 리스트 바꾸기 | `key`(그 항목), `type:'replace', data` — 새 키는 서버가 정함 |

- **블록 하나가 `action` 하나이고, 그 자리에서 나갑니다.** `ops` 의 `setVariable`·`changeVariable`·
  `list*`(일반·packed)가 저장 변수에 쓰면 `Variable.onStoreChange` 를 부르고, 엔진은 저장소가
  `change` 를 가질 때만 이 훅을 겁니다. 로컬 실행기의 저장소나 저장 변수가 아닌 변수는 `null` 이라
  다른 작품은 그대로입니다. 1초 박자의 `flushStore` 는 훅이 없는 경로를 위한 비교로 남습니다.
- **받은 변경은 그 변수 하나만 VM 에 읽습니다**(`readStore(key)`). 예전에는 `action` 하나마다
  저장 변수 전체를 덮어써서, 1초 박자로 나가기 전의 쓰기가 사라졌습니다. 「뉴온파」는 초당 약
  140개의 `set` 이 들어와 채팅 넣기가 늘 덮였고, 그때마다 2800칸 리스트를 복사해 페이지가 멈췄습니다.
  받기 전에 그 변수의 안 나간 쓰기를 먼저 보냅니다(`setBeforeChangeListener` → `flushStore(key)`).
- **순서는 서버의 `seq` 가 정합니다.** `welcome` 의 `seq` 이하는 버립니다. 변수는 변수마다 가장 큰
  `seq` 만 남기므로, 늦게 도착한 옛 `set` 이 새 값을 덮지 않고 내 쓰기의 응답(`43<id>[true, op]`)도
  같은 규칙으로 들어갑니다. 리스트는 적용한 `seq` 를 기억해 같은 연산을 두 번 넣지 않습니다. 방송이
  응답보다 먼저 와서 이미 들어갔으면, 응답 때 내가 먼저 넣어 둔 항목을 뺍니다.
- 키로 이름 붙은 항목은 키로만 찾습니다(`dmetList.exec`). 못 찾으면 아무것도 하지 않습니다.
- 넣기는 `anchor`(`''` 면 끝, 키면 그 앞)를 따릅니다.
- 내 쓰기는 바로 사본에 반영하고, 서버가 거절하면(`false`) 되돌립니다. 엔트리처럼 연결이 없을 때의
  쓰기는 그 자리에만 남고 나중에 보내지 않습니다.
- 확인: `test/extension-cloud.test.ts` — 실제 VM 과 가짜 소켓으로 넣기가 엔트리 형식으로 바로
  나가는지, `set` 60개가 쏟아진 뒤에도 남는지, 응답·방송 순서와 상관없이 한 번만 들어가는지,
  늦은 `set` 이 이기지 않는지, 거절 시 되돌리는지. 실제 서버에는 쓰지 않고, 페이지에서는 들어오는
  `action` 의 모양만 읽었습니다.

### 저장(`store`)은 확장이 맡아 두고, 설정 창에서 관리한다

`@` 로 시작하는 이름을 쓰는 작품은 Entry Save Manager 확장에 저장을 맡깁니다. 그 확장은
엔트리 실행기 위에서 도는 것이라, 실행기를 tessvm 으로 바꾸면 그 자리가 비므로 tessvm 이
같은 규약을 직접 지킵니다(AI_TESSVM.md 의 `store`).

값은 **페이지가 아니라 확장 쪽**에 둡니다. 페이지의 IndexedDB 는 playentry 의 것이라 그
바깥에서는 아무도 읽을 수 없고, 그러면 설정 창이 무엇이 저장됐는지 보여 줄 수도 지울 수도
없기 때문입니다. 그래서 확장 자신의 IndexedDB(`src/store-db.ts`, Dexie)에 작품마다 한 줄로
담고, 설정 창과 작업자가 그 한 곳을 같이 봅니다.

```
작품(페이지 세계)  --postMessage-->  content.ts  --sendMessage-->  background.ts
   save-bridge.ts      store-read/store-write        store-db.ts (Dexie · IndexedDB)
```

- `page/save-bridge.ts` 가 `SaveHost` 를 만들어 `boot` 의 `saveStore` 로 넘깁니다. 요청마다
  번호를 달고 같은 번호로 돌아오는 답을 기다리며, 5초 안에 답이 없으면(확장을 도중에 끈
  경우) 그 저장은 실패로 끝냅니다 — 작품이 영영 기다리지 않습니다.
- `content.ts`는 `store-read`와 `store-write`만 작업자로 전달합니다. `store-answer`까지
  전달하면 응답이 다시 요청이 되어 메시지가 무한히 왕복합니다. 알 수 없는 `store-*`
  메시지도 전달하지 않습니다. 브리지는 오류 응답을 실패로 처리합니다.
- 저장본 읽기는 `boot`에서 실행 버튼이 표시되기 전에 완료합니다. 실행 버튼은 저장소를
  다시 기다리지 않고 `live.start()`를 동기적으로 호출합니다. 정지 후 재실행도 VM이 보유한
  마지막 저장본을 즉시 적용하며, 설정 창의 삭제·파일 가져오기는 페이지를 다시 열면 반영됩니다.
- 브라우저 `boot`는 wasm 모듈이 없어도 숫자 함수용 JavaScript 커널을 사용합니다.
  `kernel/plan.ts`는 `@저장`·`@비동기저장`을 런타임 I/O로 분류하여 숫자 최적화에서
  제외합니다. 빈 블록 본문만 보고 최적화하면 저장 호출이 무효 연산으로 바뀝니다.
  이 함수를 호출하는 다른 함수도 호출 그래프의 자격 검사에서 제외되어 기존 저장 동작을 유지합니다.
- `background.ts` 는 크롬에서 서비스 워커, 파이어폭스에서 이벤트 페이지입니다
  (`build.ts` 의 `writeManifest` 가 각각의 키로 적습니다). 저장 요청 하나에 깨어나
  쓰기가 끝난 뒤에 답합니다.
- 설정 창은 그 데이터베이스를 **직접** 엽니다(같은 확장 오리진). 작품 이름·이름 개수·크기·
  마지막 저장 시각을 보여 주고, 줄마다 삭제와 전체 삭제가 있습니다. 팝업에서 `confirm()`
  을 띄우면 팝업이 닫히므로, 확인은 그 단추 자리에서 한 번 더 누르는 것으로 받습니다.
- **파일로 내보내고 파일에서 가져옵니다** — `dexie-export-import` 의 `exportDB` 가 만든
  json 을 `tessvm-save-<날짜>.json` 으로 내려받고, 같은 파일을 `importInto` 로 되읽습니다
  (`overwriteValues: true` — 파일에 있는 작품은 덮어쓰고, 파일에 없는 작품은 그대로 둡니다.
  그래서 다른 컴퓨터의 저장을 한 파일씩 합칠 수 있습니다). 읽기 전에 `peakImportFile` 로
  `databaseName` 을 보고 `tessvm-store` 가 아니면 **반쯤 읽지 않고 거절**합니다.
  내려받기는 팝업이 만든 `blob:` 주소를 `<a download>` 로 누르는 것이라 권한이 더 필요하지
  않습니다. 애드온은 `dexie` 를 맨 이름으로 임포트하므로, 벤더링할 때 그 줄도 벤더 파일로
  고쳐 씁니다(`build.ts` 의 `copyVendor`).

**세이브 매니저와는 자리가 다릅니다.** 그쪽은 playentry 의 `localStorage` 이므로 엔트리
실행기로 저장한 값이 tessvm 으로 이어지지는 않습니다. 로컬 실행기(`tessvm run`)는 확장이
없으므로 tessvm 기본값인 페이지 쪽 Dexie 저장소를 씁니다 — 이것도 또 다른 자리입니다.

`test/extension-save.test.ts`는 실제 페이지 브리지·내용 스크립트·작업자 코드를 함께 실행해
요청과 응답이 한 번씩만 전달되는지 검사합니다. 저장소 I/O와 확장 API만 테스트 대역이며,
`SaveHost`를 직접 대역으로 바꾸지 않습니다. 오류 응답, 외부 창 메시지, 작품별 격리도 검사합니다.
VM은 브라우저와 같은 `kernel: () => null` 설정으로 실행합니다. 커널을 끄는 기본 생성자
설정에서는 저장 함수 최적화에 의한 누락을 검출할 수 없습니다. `test/store.test.ts`도 같은
설정에서 동기·비동기 저장과 저장을 감싼 함수의 대기 동작을 검사합니다.
`test/fixtures/save-project.json`은 공개 작품 `69b3ef8e0075070c7c1d0aca`의 감지·기록·저장
스크립트와 변수·함수를 추출한 데이터입니다. 에셋과 그리기 전용 오브젝트를 제외하고 원래
블록을 유지합니다. Tess 변환 후 VM에서 그리기 진입, `@저장` 호출, 저장 화면 진입, 새 페이지의
복원 및 초기화 후 다시 열기를 검사합니다. 실제 플레이어 DOM의 실행 버튼도 눌러 저장소 응답과
관계없이 시작·정지 후 재시작이 동기적으로 실행되는지 검사합니다. 기존의 접두사 필터에서는
응답 재전송 검사가 실패합니다.

### 에셋 주소 — 하나 빠져 있다

응답의 그림·소리에는 `fileurl` 이 없습니다. 엔트리 실행기가 `filename` 에서 만들어 쓰기
때문입니다. `entry.min.js` 의 규칙을 그대로 옮깁니다.

| 종류 | 주소                                                              |
| ---- | ----------------------------------------------------------------- |
| 그림 | `/uploads/<이름[0:2]>/<이름[2:4]>/image/<이름>.<png\|svg>`         |
| 소리 | `/uploads/<이름[0:2]>/<이름[2:4]>/<이름><ext 또는 .mp3>`           |

**소리에는 `sound/` 칸이 없습니다.** `Entry.getSoundPath` 는
`… + Entry.soundPath + filename + ext` 인데 playentry 의 `soundPath` 는 빈 문자열입니다.
`image/` 를 보고 `sound/` 를 넣으면 전부 404 입니다(확인함).

### 좋아요 유도 생략 (`like-prompt.ts`)

설정 `skipLikes`(기본 켜짐)가 켜져 있으면 `fetchWork` 다음, `toTessProject` 앞에서
`skipLikePrompts(work)` 가 작품을 제자리에서 고칩니다. 판정은 블록 구조만 봅니다 — 블록
종류, 트리 모양, 식의 숫자 상수. 이름·id·그림은 보지 않고, id 는 같은 자리끼리 같은지만 봅니다.

| 형태 | 조건 | 고친 모양 |
| ---- | ---- | --------- |
| 명단 관문 (`gateExit`) | `when_scene_start`(첫 장면은 `when_run_button_click` 도) 스레드에서, 조용한 블록(아래 `quiet`)만 지난 뒤 공유 리스트에 보는 사람(`get_nickname`·`get_user_name`)이 있는지 묻는 `if_else`/`_if`(`boolean_not` 으로 뒤집은 것 포함). 통과 쪽은 조용한 블록 뒤 장면을 떠나고, 막는 쪽은 같은 리스트에 보는 사람을 추가하며 추가·`stop_object`·조용한 블록만 있고 떠나지 않음. `_if(없음)` 꼴은 막는 쪽에 `stop_object` 가 있어야 함(없으면 등록일 뿐 관문이 아님). 장면의 다른 출구는 보지 않음 | 장면 이동만 남김 |
| 연출 장면 | `when_scene_start` 스레드에 정해진 탄성 애니메이션 묶음(`POP_AND_SETTLE`, `POP_HOLD_SHRINK`)이 이어서 있고, 그 뒤에서(같은 장면의 신호 처리까지 따라가) 다른 장면으로 나감 | 스레드를 그 장면 이동 하나로 바꿈 |

첫 장면을 고쳤을 때 `redirects` 는 그 장면의 다른 시작하기 버튼 스레드가 조용하거나 장면 이동뿐일
때만 넣습니다(첫 장면을 건너뛰면 그 스레드들도 실행되지 않기 때문). 같은 쌍은 한 번만 넣습니다.

반복 횟수와 기다리는 시간은 아무 값이나 받고, 탄성 식의 상수는 같아야 합니다. 연출 장면을
하나라도 고치면(`timed > 0`) 시작 버튼이 하트(`HEART_START_ICON`, `.is-heart`)로 바뀌고,
명단 관문만 고친 작품은 원래 버튼 그대로입니다.

스크립트만 고치면 고친 장면에 한 프레임 들어갔다 나오면서 그 장면이 잠깐 그려집니다. 그래서
`skipLikePrompts` 는 고친 장면과 나가는 장면을 `redirects`(`work.scenes` 의 번호 쌍)로도
돌려주고, `player.ts` 가 이를 지은 프로젝트의 장면 id 로 바꿔(컴파일은 장면 순서를 지킴)
`boot({ sceneRedirects })` 로 넘깁니다. tessvm 은 그 장면을 아예 들르지 않습니다. 설정을 바꾸면
`main.ts` 가 `data-tessvm-likes` 를 보고 실행기를 다시 만듭니다.

명단 관문의 "공유 리스트"는 `isCloud` 또는 `isRealTime`(실시간 리스트) 인 리스트입니다.

"시작 장면"(`startScenes`)은 처음 두 장면, 그리고 그 장면들의 `when_scene_start`(첫 장면은
`when_run_button_click` 도) 스레드가 스스로 넘어가는 장면을 반복해서 모은 것입니다. "스스로
넘어감"(`exitFrom`)은 장면 이동 블록까지, 보낸 신호의 `when_message_cast` 와 만든 복제본의
`when_clone_start`(`create_clone` 대상, `self` 는 그 스레드의 오브젝트)를 같은 장면 안에서 따라가
찾습니다. "좋아요 요청 오브젝트"(`asksForLike`)는 이름·글상자 글·모양 이름 중 하나가
`LIKE_REQUEST` 에 맞는 오브젝트입니다. `LIKE_REQUEST` = (좋아요·좋댓·좋관·좋북·좋&관·좋&북·관심작품·북마크)
뒤 15자 안에 눌러·누르·부탁·꾹·해주·좀·필수·요청, 또는 "좋아요와 관심작품"처럼 둘을 잇는 꼴.

"조용한 블록"(`quietIn`)은 보이는 것만 바꾸는 블록입니다: `PASSIVE`(기다리기·보이기·말하기·
읽어주기(`read_text`, `read_text_wait_with_block`)·소리(모두 멈춤·음량 포함)·효과·모양·크기·늘이기·
이동·회전·방향·앞뒤 순서·글상자 쓰기와 색·`repeat_basic`·`delete_clone`), 그 장면에서만 쓰이는
변수(`sceneVariables`: 다른 장면 오브젝트와 함수가 쓰지 않는 변수)의 `set_variable`·
`change_variable`, `repeat_inf`·`repeat_while_true`(나가는 길 위에서는 안 됨), `stop_object(otherThread)`,
그리고 시작시키는 스레드(신호 처리·복제본 시작)가 모두 조용한 `message_cast`·`create_clone`.

| 형태 | 조건 | 고친 모양 |
| ---- | ---- | --------- |
| 짧은 컷 장면 (`passiveExit`, `leadsQuietly`) | 시작 장면에 보이는(처음부터 보이거나 스크립트가 보이게 하는) 좋아요 요청 오브젝트가 있거나 그 스레드가 쓰는 `text` 상수가 요청이고(읽어주기 요청 등), 장면 시작 스레드(첫 장면은 시작하기 버튼 스레드도)가 조용한 블록만 실행한 뒤 장면을 떠남. 신호·복제본으로 떠나면 떠나는 스레드는 출구까지, 같이 시작되는 다른 스레드는 끝까지 조용해야 함(카운트다운, 복제본 페이드, 시작하기 → 신호 → 작품 화면 흉내 애니메이션 포함). 장면 이동 하나뿐인 스레드는 고치지 않음 | 연출 장면과 같이 장면 이동 하나로 바꿈(`timed`) |
| 요청 모양 카드 (`dropLikeCards`) | 시작 장면의 실행되는 스레드에서, 이름이 `LIKE_REQUEST` 인 모양으로 바꾸는 블록 바로 뒤에 `wait_second` 가 하나 이상 있고 그 뒤에도 블록이 이어짐 | 모양 바꾸기와 그 기다리기를 지움(`timed`). 스레드 끝에 있는 요청 모양은 그대로 |
| 겹쳐 뜨는 안내 (`hideLikeOverlays`) | `overlayScenes`(처음 두 장면 중 끝 장면이 아닌 것. 끝 장면 = 첫 장면이 아니고, 장면 시작 스레드가 떠나지 않고, 클릭·키 입력 모자 블록도 없는 장면)의 요청 카드(`likeCard`: 글상자는 글이 `LIKE_REQUEST`, 그림 오브젝트는 이름이 `LIKE_REQUEST` 이거나 모양 이름이 모두 `LIKE_WORDS` 이고 하나 이상 `LIKE_REQUEST`. 클릭·키 입력 모자 블록이 없고, `_if`·`if_else`·`repeat_while_true` 안에서 보이지 않음) 중, 실행되는 스레드(모자 블록 `when_*`/`mouse_click*` 아래)에 `func_*` 이 없고 쓰는 글(`text_write`·`text_append`·`text_prepend`·`dialog`·`dialog_time`)의 상수가 모두 `LIKE_WORDS` 에 맞으며, 다른(숨기지 않는) 오브젝트의 블록이 그 id 를 가리키지 않음 | `entity.visible = false`, `show`·`dialog` → `hide`, `dialog_time` → 같은 시간의 `wait_second`. 스크립트·변수·리스트 동작은 그대로 |

`hideLikeOverlays` 는 `player.ts` 에서 `skipLikePrompts` 바로 다음에 같은 `skipLikes` 설정으로
실행되며, 숨긴 오브젝트 id 를 돌려줍니다. 시작 버튼 모양은 바꾸지 않습니다.

#### 새 유형 학습 (`like-survey.ts`, `like-learn.ts`, `like-learned.ts`)

```
pnpm like-survey [--count 40] [--write] [--save DIR] [--load DIR]
```

인기 작품(`/project/list/popular` 의 csrf 토큰·쿠키 → `SELECT_PROJECTS`
`{ ranked: true, pageParam: { sort: 'ranked', display } , term: 'all' }` → 작품마다
`SELECT_PROJECT`)을 받아 아직 생략하지 못하는 시작 부분 좋아요 유도를 찾고, 학습할 수 있는
것을 `src/page/like-learned.ts`(`LEARNED_PROMPTS`)에 덧붙입니다. `--write` 가 없으면 보고만
합니다. `like-prompt.ts` 의 `ANIMATIONS` = `BUILT_IN_ANIMATIONS` + 학습된 묶음이고, 학습된
묶음은 연출 장면(`timed`)으로 다룹니다. 이 컨테이너처럼 프록시를 거치는 곳에서는 Node 의
`fetch` 가 프록시를 읽도록 `NODE_USE_ENV_PROXY=1` 을 붙여 실행합니다.

| 단계 | 규칙 |
| ---- | ---- |
| 시작 장면 | `startScenes`(위) |
| 신호 (`likeSignals`) | 장면 오브젝트의 이름, 글상자 글, 모양·소리 이름, 스크립트의 `text` 블록 중 `LIKE_WORDS`(좋아요·좋댓·하트·북마크·♥❤♡·like) 에 맞는 것 |
| 후보 (`findCandidates`) | 시작 장면 중 기존 규칙으로 건너뛰지 못하고 신호가 있는 장면. 스스로 떠나지 않는 장면은 `hideLikeOverlays` 가 숨기는 오브젝트를 신호에서 뺌 |
| 묶음 (`learnRun`) | 장면 시작 스레드에서 장면을 떠나는 첫 블록(신호 처리 포함, `exitFrom`) 앞까지. 앞쪽 `wait_second` 는 버림. 블록 3개 이상, 기다리는 블록(`HOLDS`) 하나 이상, `func_*` 없음 |
| 추상화 | 변수·리스트 id → 같은 자리끼리 묶는 `ref`, 그 밖의 id(장면·신호·오브젝트·모양·소리·함수·표) → `ANY`, `get_pictures`/`get_sounds` → `ANY`, `calc_basic` 바로 아래 숫자 → 그 값, 다른 곳의 `number`/`text` → `ANY` |
| 검증 | 학습한 묶음을 더해 그 장면이 실제로 건너뛰어지는지 확인 |
| 교차 검사 (`survey`) | 조사한 모든 작품에서 새 묶음 때문에 새로 건너뛰는 장면에 신호가 없으면 그 묶음을 버림(`rejected`). 이미 저장된 묶음과 같은 JSON 은 다시 넣지 않음 |

저장 형식은 JSON 그대로이며 `ANY` 는 `{ "any": true }` 입니다(`storePattern`/`revivePattern`).

2026-12-15 인기작 40개 조사 결과: 시작 부분에 신호가 있는 미생략 장면 11곳 중 학습된 것은
초시계 대기 장면 하나(`choose_project_timer_action START` → `wait_until_true(N <= 초시계)` →
`RESET` → 장면 이동)입니다. 나머지는 장면을 떠나지 않는 안내(게임 장면 안의 글·팝업, 단일
장면 작품)라 장면 건너뛰기로는 처리할 수 없습니다. 실시간 리스트 명단 관문 1곳은 공유 리스트
판정 확장으로 처리됩니다.
짧은 컷 장면 1곳(소리 재생 후 이동)과 겹쳐 뜨는 안내 3곳(게임 장면 위 2초 글상자, 시작 팝업의
좋아요 문구, 처음 보는 사람에게 남는 좋아요 그림)은 위 두 규칙으로 처리됩니다. 남은 보고 항목은
내레이션 속 한 줄, 끝 장면·게임 안 문구, 작품 전체가 요청인 경우, 하트 등 게임 요소 오탐입니다.

2026-12-15 조회수 상위 40 · 좋아요 상위 40 · 최근 스태프 선정 30(중복 제외 97개) 조사로 바뀐 점:

- 오탐 3곳을 걷어냄: 변수 조건으로 함께 뜨는 작품 안 평가 창의 질문 글상자, 모양 여러 개 중 하나만
  요청인 타이틀 오브젝트, 클릭하면 다른 장면으로 가는 요청 스티커. → `likeCard` 의 입력·조건부
  보이기·모양 조건, 글상자는 이름 대신 글만 봄.
- 새로 건너뜀(시작 방해): 닉네임을 읽어주기로 말한 뒤 넘어가는 썸네일 장면, 장면 전용 변수로 세는
  2초 카운트다운, 4초 경고 뒤 복제본 페이드로 넘어가는 경고 장면 3곳("좋관" 문구), 로그인한 사람에게만
  6.5초 보이는 요청 모양 카드.
- 일부러 남긴 것: 다른 오브젝트가 무작위로 고르는 대사 한 줄에만 요청이 있는 로딩 장면(요청 상수는
  떠나는 스레드 자신의 것만 봄), 게임 안 보상·선물 뒤 대기, "하트 눌러" 꼴(게임 안 하트 조작과 구분이
  안 됨), 끝 장면 요청.
- 스태프 선정작 2곳이 같은 템플릿을 씀: 엔트리 작품 화면을 흉내 낸 그림이 올라와 좋아요·북마크가
  눌리는 모양으로 바뀌고 확대·페이드한 뒤 다음 장면으로 가는 약 11초 인트로와, 그 위에 잠깐 뜨는
  "좋&북 요청" 그림. 요청 문구가 그림 안에만 있어 오브젝트 이름 "좋&북 요청"으로만 알 수 있음.
  시작하기 버튼 → 신호 → 애니메이션 경로와 장면 시작 경로 둘 다 처리됨.
- 시작을 막는 관문은 표본에 공유 리스트 관문 1곳뿐이며 기존 규칙으로 처리됨. 판정을 블록 순서
  대신 의미(통과 쪽 출구, 막는 쪽 추가·정지)로 바꿔 앞선 조용한 블록·뒤집은 조건·아이디 기준·
  시작하기 버튼 스레드 변형도 받음.

## 4. 실행기 화면

`boot()`(tessvm) 위에 엔트리와 같은 배치를 올립니다.

```
┌───────────────────────────────┐
│  무대 (16:9, 시작 전에는 썸네일)  │
├───────────────────────────────┤
│ ◼ ❚❚      X: 0  Y: 0    부스트모드 ⬤  ⛶ │  47px, 흰 바탕
├───────────────────────────────┤
│ 오류로 멈췄습니다 — …             │  오류가 났을 때만
└───────────────────────────────┘
```

- **시작 전 화면**은 작품 썸네일(`project.thumb`)에 재생 단추입니다. tessvm 은 멈춰 있어도
  첫 프레임을 그리므로, 덮개에 `z-index` 를 줘서 캔버스 위에 올립니다 — 덮개가 먼저
  들어가고 `boot()` 이 무대를 그 뒤에 넣기 때문입니다.
- **오류 줄**은 두 가지를 씁니다. 붉은 줄은 실행을 멈춘 오류(스크립트 오류와, 한 프레임을
  끝내지 못한 오류 — AI_TESSVM.md 12장)이고, 노란 줄은 **이 실행기가 아직 모르는 블록**의
  목록입니다. 모르는 블록은 아무것도 아닌 것으로 컴파일되므로, 그 블록으로 장면을 짓는
  작품은 조용히 반쯤 빈 채로 돕니다 — 작품이 고장 난 것처럼 보이지 않게 적어 둡니다.
- **부스트모드**는 `vm.boost` 를 그대로 켜고 끕니다. tessvm 은 부스트와 상관이 없지만
  작품이 `boost_mode?` 로 갈라지는 경우가 있어서 필요합니다.
- **오류**는 토스트를 띄우지 않습니다. `vm.onError` 가 오면 작품을 세우고 시작 전 화면으로
  돌아간 뒤, 맨 밑 줄에 오브젝트 이름과 함께 작게 씁니다. 같은 블록의 같은 오류는 한 번만
  적습니다.
- **키 입력은 실행기 안에서만** 받습니다(`BootOptions.keyTarget`). 실행 페이지와 달리
  작품 페이지에는 댓글 입력칸이 있어서, `window` 에서 키를 읽으면 댓글을 쓰는 동안 작품이
  같이 움직입니다. 그렇게 받은 키는 페이지로 내려보내지 않습니다 — 아래를 봅니다.
- **조작줄을 마우스로 누르면 포커스를 작품에 돌려줍니다.** 단추와 스위치는 눌린 뒤에도
  포커스를 쥐고 있어서, 부스트 스위치를 켠 다음 누른 방향키가 작품이 아니라 페이지로
  갔습니다. `click` 의 `detail` 이 0 이면 키보드로 그 칸을 쓴 사람이므로 그대로 둡니다.
- **물어보기 입력창**은 tessvm 이 만드는 것이라 그 스타일(`src/web/ask-style.ts`)도 tessvm
  에서 가져와 `<style>` 하나로 넣습니다. 확장이 따로 베껴 쓰면 실행 페이지와 어긋납니다.
- **조작줄은 상태가 바뀔 때만 다시 그립니다.** 100ms 마다 단추의 `innerHTML` 을 새로 쓰면
  누른 순간의 노드가 떼는 순간 전에 문서에서 빠져서, 브라우저가 그것을 클릭으로 치지
  않습니다. 일시정지가 안 먹히던 이유가 이것이었습니다.

### 벡터 모양

`entry-project.ts` 는 벡터로 그린 모양에 `.svg` 와 `.png` 주소를 **둘 다** 실어 주고,
어느 쪽을 쓸지는 렌더러가 정합니다(규칙은 AI_TESSVM.md). 팝업의 '벡터 모양 그대로 쓰기'
스위치는 `chrome.storage` 에 남고, 내용 스크립트가 마운트 지점의 `data-tessvm-svg` 로
넘겨 `boot({ svg })` 까지 갑니다. 이 값은 실행기를 만들 때 읽으므로, 스위치를 바꾸면
내용 스크립트가 마운트 지점을 지우고 다시 만듭니다.

`viewBox` 없이 `width`·`height` 만 가진 벡터는 렌더러가 굽기 전에 제 크기로 `viewBox` 를
붙입니다(AI_TESSVM.md `sizedVector`). 이것이 없으면 '벡터 모양 그대로 쓰기'를 켰을 때
`cube.ent` 의 네모처럼 모양이 원래 픽셀 크기로 구석에 작게 그려집니다.

### 손그림 화면 (`page/player.ts`, `player.css`)

팝업과 같은 결(종이 `#fbfaf4`, 크림 `#f3f1e8`, 잉크 `#1e2b24`, 민트 `#16d799`)입니다. 조작줄과 오류 줄만은 흰 바탕(`#fff`, 위 경계 `#efede5`)으로 두어 무대 아래가 엔트리처럼 깔끔합니다.

- **아이콘**은 `pen()` 이 만드는 viewBox 24 의 선 그림(`ICONS`: stop·pause·play·prev·next·
  enterFull·exitFull, 클래스 `pen`)입니다. 시작 단추(`START_ICON`)는 원판 위에 4장의
  테두리가 번갈아 보이는 `.tessvm-boil` 과 형광펜, 재생 삼각형입니다.
- **로딩**은 덮개 안 종이 바탕(`#fbfaf4`)의 `.tessvm-loader` 에 문구(`.tessvm-status`: 글·점·퍼센트), 연필 선
  (`.tessvm-line`, `LOADING_LINE`), 팁(`.tessvm-tips`, `TIPS` 3개가 돌아감)입니다.
  `setStatus(text, fraction = null)` 이 유일한 입구입니다 — 빈 글이면 숨기고, `fraction`
  이 없으면 `.is-sweep` 으로 선이 오가며, 있으면 잉크 선의 `stroke-dashoffset`
  (`pathLength` 100)을 줄이고 형광펜 마커를 `getPointAtLength` 로 선 위에 둡니다.
  단계는 "작품을 불러오는 중"(비율) → "작품을 Tess 로 옮기는 중" → "실행기를 준비하는 중"
  입니다. 로딩에는 로고를 넣지 않습니다.
- **오류 줄**은 글을 `span` 으로 싸서(`writeRow`) 형광펜이 줄마다 이어집니다 — 실패는 붉은
  형광펜, `.is-notice` 는 노란 형광펜입니다.
- **우클릭 메뉴**는 애니메이션 없이 바로 뜨는 종이 카드(모서리 5~8px)에 항목마다 아이콘(`MenuItem.icon`)과 글 `span`, 형광펜
  hover, 연필 `hr` 입니다. 부스트 스위치는 `SWITCH_ICON` 의 손그림 토글입니다.
- 모든 움직임은 `prefers-reduced-motion` 에서 멈춥니다.

### 아이디·닉네임 — 현재 계정 상태

`signed-in.ts`는 `#__next`의 React 루트에서 Redux Provider의 `store.getState()`를
읽어 `common.user.username`·`nickname`을 VM의 `id`·`nickname`으로 변환합니다.
React 18의 `__reactContainer$…` 루트와 이전 `_reactRootContainer` 루트를 지원하며,
현재 트리의 노드를 최대 100개 탐색합니다. 계정의 이름 필드만 VM으로 전달하고
추가 네트워크 요청이나 로그인 응답 가로채기를 수행하지 않습니다.

React 루트가 아직 준비되지 않았거나 저장소를 읽을 수 없는 경우에만 서버 렌더링
자료인 `__NEXT_DATA__.props.pageProps.initialState.common.user`를 사용합니다.
현재 저장소에 `user` 항목이 있으면 `null`·`undefined`·빈 객체도 현재 로그아웃 상태로
처리하여 서버 자료의 이전 계정으로 되돌아가지 않습니다. 두 이름이 모두 없으면
VM에는 `null`을 전달하고 두 블록은 `guest`를 반환합니다.

`player.ts`는 기존 100ms 관리 주기에서 계정을 다시 읽고 변경된 이름을 `vm.user`에
반영합니다. 실행기 준비 직후와 시작 버튼 처리 직전에도 동기화하므로 에셋을 읽는
동안의 로그인과 다음 관리 주기 이전의 계정 변경도 반영합니다. 실행기를 다시 만들거나
작품의 실행 상태를 초기화하지 않으며, 정리 시 기존 타이머와 함께 갱신이 중단됩니다.

React 루트나 Redux Provider 구조가 바뀌면 현재 상태를 찾지 못하고 서버 자료를
사용할 수 있습니다. `test/extension-user.test.ts`는 두 루트 형식, 로그인·닉네임 변경·
계정 전환·로그아웃, 저장소 오류 시 대체 읽기, 실행 중 및 시작 직전의 동기화를 검사합니다.

**아이디는 앞 두 글자만 남깁니다** — `ddtt786` → `dd*****`. 팝업의 '아이디 보이기'
스위치를 켜면 가리지 않고, `chrome.storage` 에 남아 `data-tessvm-mask` 로 넘어가
`boot({ maskUserId })` 까지 갑니다. 벡터 모양 스위치와 달리 **실행기를 다시 만들지
않습니다** — VM 이 블록을 돌릴 때마다 이 값을 읽으므로, 내용 스크립트가 보낸
`{ __tessvm: 'mask' }` 를 받아 돌고 있는 작품에 그대로 넣습니다. 닉네임은 가리지
않습니다.

디버그 패널의 '실행 환경 흉내내기' 에도 같은 세 칸이 있습니다(AI_TESSVM.md).

## 5. tessvm 에 더한 것

확장이 필요로 해서 넣었고, 실행 페이지의 동작은 그대로입니다.

| 자리                        | 내용                                                         |
| --------------------------- | ------------------------------------------------------------ |
| `BootOptions.keyTarget`     | 키를 읽을 대상. 기본값은 `window`                            |
| `TessVmHandle.dispose()`    | 프레임 루프·리스너·캔버스·오디오를 놓는다                    |
| `PixiRenderer.destroy()`    | WebGL 컨텍스트와 캔버스를 놓는다                             |
| `WebAudioEngine.close()`    | 오디오 컨텍스트를 닫는다 (브라우저가 몇 개까지만 허용)       |
| `BootOptions.user`          | `아이디`·`닉네임` 이 답할 사람. 없으면 둘 다 `guest`         |
| `BootOptions.maskUserId`    | 아이디의 앞 두 글자만 남긴다. 끄지 않으면 켜짐               |
| `BootOptions.store`         | 공유·실시간 변수를 둘 곳. 확장은 `null` 을 넘긴다            |

playentry 는 SPA 라 작품 사이를 오갈 때 문서가 그대로입니다. `dispose()` 가 없으면
`requestAnimationFrame` 루프와 오디오 컨텍스트가 작품마다 쌓입니다. 실행기는 마운트
지점이 문서에서 빠졌는지 100ms 마다 보고, 빠졌으면 스스로 정리합니다.

### 음성 인식 — 마이크 허락과 표시

`boot` 가 `EntrySpeechRecognizer(extras.askMicrophone, frame)` 를 만들어 `vm.recognizer` 로
겁니다(구현은 AI_TESSVM.md §18.1). 확장이라 생기는 것은 둘입니다.

- **허락 창.** 페이지가 playentry.org 라 브라우저의 마이크 권한은 사이트 것을 그대로 씁니다.
  그래서 작품이 처음 들으려 할 때 확장 쪽 확인 창(`마이크 사용`, 아이콘 `mic`)을 먼저 띄워,
  소리가 엔트리 음성 인식 서버로 간다는 것을 알립니다. 다른 창이 떠 있으면 200ms 마다 다시
  시도하고, 실행기가 정리되면 거절로 끝납니다. 답은 그 실행기 안에서 기억합니다.
- **표시.** `.tessvm-mic` 가 듣는 동안 `듣는 중`(빨간 점이 깜박임), 소리크기 때문에 열어 둔
  동안 `마이크 켜짐` 을 보여 줍니다. `dispose()` 가 마이크와 표시를 함께 놓습니다.

확인한 것: 가짜 마이크(`--use-file-for-fake-audio-capture`)로 띄운 헤드리스 Chromium 에서
허락 창 → `듣는 중` → 문장 인식 → 번역 블록까지 실제 사이트에서 이어지고, 멈추면 표시가
사라지는 것.

### 전체화면은 작품만 보인다

`:fullscreen` 과 `.is-full`(자바스크립트가 다는 표시) 둘 다에 같은 규칙을 겁니다.

- **조작줄을 `display: none` 으로 내립니다.** 정지·일시정지·좌표·부스트·전체화면 단추가
  모두 그 안에 있으니 전체화면에서는 아무 메뉴도 남지 않습니다. 나가는 길은 Esc 입니다.
  `!important` 를 붙입니다. 다른 확장(Entry Sync 1.1.2)이 `.tessvm-bar { display: inline-flex
  !important }` 를 페이지에 넣어 연결 배지를 조작줄에 꽂는데, `!important` 없이는 그 규칙이 이겨서
  전체화면에서도 줄이 보였습니다. 이쪽 선택자(`.tessvm-player.is-full .tessvm-bar`)가 더 구체적이라
  `!important` 끼리는 이쪽이 이깁니다. 배지는 조작줄 안에 있으므로 같이 숨습니다.
- **알림 줄은 무대 위로 올립니다**(`position: absolute`). 전체화면에서 무대 밑에 줄이
  하나 깔리면 그만큼 작품이 줄어듭니다. 자리를 차지하지 않으니 무대는 화면 전체를 씁니다.
- 단추가 사라지면 **눌렸던 그 단추도 사라져** 키가 아무에게도 가지 않으므로,
  전체화면에 들어가는 순간 실행기(`root`)에 초점을 되돌립니다.

### 우클릭 메뉴 — 조작줄이 닿지 못하는 자리

무대를 우클릭하면 정지·일시정지(또는 시작·이어서 하기)·이전 장면·다음 장면·전체화면이
뜹니다. 엔트리에는 없는 것이고, 여기에 둔 이유는 둘입니다.

- **전체화면에서는 조작줄이 없습니다**(위 참고). 메뉴는 실행기(`root`) 에 붙으므로 그대로
  남고, Esc 말고도 나갈 길이 생깁니다.
- **장면을 넘기는 길이 없었습니다.** 실행 페이지에는 디버그 패널이 있지만 확장에는
  없어서, 그중 손이 자주 가는 것만 여기로 옮겼습니다.

전역 일반 변수 `$MOUSE_BUTTONS` 또는 `$M_BUTTONS`가 있는 작품은 우클릭을 입력으로
사용하므로 메뉴를 **Ctrl+우클릭**으로 엽니다. 일반 우클릭의 브라우저 메뉴는 막습니다.
변수가 없는 작품은 기존 우클릭 메뉴를 유지합니다. 판정은 `vm.extras.uses.mouseButtons`를
사용하므로 오브젝트 지역 변수와 리스트는 단축키를 바꾸지 않습니다.

줄은 **열 때 만듭니다.** 그래야 지금 상태 그대로 — 멈춰 있으면 `시작하기`, 첫 장면이면
`이전 장면`이 꺼진 채로 — 나옵니다. 장면 이동은 `vm.ops.startNeighborScene` 이고,
누른 뒤에는 실행기가 다시 키를 가져갑니다.

모양은 **고정 픽셀**입니다. 무대 폭을 따라가는 것은 엔트리가 캔버스 안에 그리는 것
(대답 입력칸)뿐이고, 이것과 허용 창은 실행기가 보는 사람에게 말하는 자리입니다.
확장이 얹히는 playentry.org 에는 `input, select, textarea, button { appearance: none;
border-radius: 0; background: none }` 같은 전역 초기화가 있어서, 우리 규칙은 모두
클래스를 하나 앞에 붙여 그보다 무겁게 씁니다(`line-height` 도 0 으로 눌립니다).

### 모르는 블록 알림은 꺼 두는 것이 기본이다

옮기지 못한 블록이 있으면 무대 아래에 한 줄로 알렸는데, 보는 사람에게는 손댈 수 없는
정보라 기본적으로 띄우지 않습니다. 팝업의 **모르는 블록 알리기** 스위치(`notice` 키,
기본 꺼짐)를 켜면 그때부터 보입니다.

문구는 켜져 있든 아니든 실행기가 들고 있으므로, 스위치를 켜면 작품을 다시 불러오지 않고
바로 나타납니다 — `mask` 와 같은 길(`postMessage` → `setShowNotice`)입니다. 실패(빨간 줄)는
이 스위치와 상관없이 언제나 보입니다.

### 설정 창은 단추 하나와 그 아래 설정이다

툴바 단추 뒤의 창(`src/popup`)에서 **실행기 자체는 가운데 둥근 단추 하나**입니다 — 누르면
켜지고 다시 누르면 꺼지며(`role="switch"` · `aria-checked`), 그 상태가 머리줄 로고의 t 네모와
아래 상태 낱말(`#state`, 형광펜)·문구(`#note`)에 함께 나타납니다. 단추를 직접 누른 뒤에만
`body.is-live` 가 붙어 호·불꽃 그리기 같은 움직임이 돕니다 — 창을 열 때는 움직이지 않습니다.
스위치·빈 상태·내보내기/가져오기 아이콘은 모두 인라인 svg 손그림이고, 지우기 확인
(`.is-sure`)은 붉은 형광펜입니다. 벡터·아이디 보이기·모르는 블록 알림은 그 실행기의 설정이라
카드 하나에 묶여 있고, 실행기가 꺼져 있으면 흐려집니다(누를 수는 있습니다).

- 호와 불꽃은 `stroke-dasharray` 의 간격을 경로 길이보다 길게(`100 102`, `10 12`) 둡니다.
  간격이 경로와 같으면 숨긴 상태에서도 끝에 길이 0 대시가 남아 둥근 끝이 점으로 찍힙니다.
- 크롬은 팝업을 열 때 첫 단추(전원)에 포커스를 주고 그것이 `:focus-visible` 에 걸리므로,
  포커스 테두리는 첫 `keydown` 뒤에 붙는 `body.is-keyed` 아래에서만 그립니다.
- **아이디 보이기**(`#reveal`)는 저장 키 `mask` 를 뒤집어 보여 줍니다. 켜면 `mask: false`
  (작품이 아이디 전체를 읽음), 끄면 `mask: true`. 키와 기본값(가림)은 그대로입니다.

값은 예전과 같은 키(`enabled`·`svg`·`mask`·`notice`)로 곧바로 저장소에 씁니다. 창을 여는
것만으로는 아무것도 쓰지 않습니다 — 읽어서 그대로 보여 주기만 합니다.

### 바닐라 실행 — 그 작품만 엔트리 실행기로

시작 화면 왼쪽 아래의 꽃 배지(`.tessvm-runner-swap.is-vanilla`)를 누르면 그 페이지에서
그 작품만 엔트리 실행기로 돌립니다. 작품 변수에 **`$VANILLA`**(대문자 그대로)가 있으면
배지를 누르지 않아도 처음부터 그렇게 합니다. 엔트리 실행기 위 왼쪽 아래에는 `t` 배지
(`.is-tessvm`)가 떠서 tessvm 으로 돌아올 수 있습니다. 두 배지는 평소엔 동그라미만 보이고,
올리면 글자가 펼쳐지며 그림이 움직입니다(꽃잎 돌기 · t 흔들기, `steps`).

| 누가                | 무엇을                                                        |
| ------------------- | ------------------------------------------------------------- |
| `player.ts` (페이지) | 꽃 배지 · `$VANILLA` → `postMessage({__tessvm:'use-vanilla', project})` |
| `content.ts` (격리) | `Held.vanilla` 를 세우고 `showVanilla`: 마운트를 걷고 원래 주소·보임을 되돌린 뒤 `t` 배지를 프레임 뒤에 붙임 |
| `main.ts` (페이지)  | 250ms 마다 `iframe[data-tessvm-held]` 전부의 `contentWindow.Entry.engine.state` 를 읽어, 도는지(`run`·`pause`)가 바뀔 때마다 `vanilla-running {project, running}` (프레임이 비워지면 그 작품의 `false`) |
| `content.ts`        | `vanilla-running` → `swapGone = running`, 도는 동안 배지를 치우고 멈추면 다시 붙임 |

- 실행 상태는 페이지 세계만 볼 수 있습니다(격리 세계에선 프레임의 `Entry` 가 보이지 않음).
  같은 출처(`/iframe/…`)라 페이지 세계에서는 바로 읽힙니다.
- `applyAll`·`hold` 는 `mount` 대신 `place` 를 부릅니다. 주소를 되돌리는 순간 관찰자가 그
  변화를 다시 보는데, `place` 가 `vanilla` 를 보고 비우지 않습니다. 같은 프레임이 다른 작품으로
  바뀌면 `vanilla`·`forced`·`swapGone` 은 지워집니다.
- `t` 를 누르면 `forced` 가 서고, 새 마운트 지점에 `data-tessvm-runner="tessvm"` 이 붙어
  플레이어가 `$VANILLA` 를 다시 보지 않습니다.
- 배지는 멈춰 있을 때만 보입니다 — tessvm 의 꽃 배지는 시작 화면(`.tessvm-cover`)에 있어
  실행 중에는 화면과 함께 가려지고 정지하면 돌아오며, 엔트리의 `t` 배지는 위의
  `vanilla-running` 으로 숨겼다가 다시 붙습니다.
- 꽃 배지는 작품을 다 불러온 뒤 시작 단추와 함께 나타납니다. 불러오는 중에 바꾸면 반쯤 지은
  실행기를 버리게 되어 그 자리에서 멈춘 것처럼 보였습니다.
- 감시는 주고받는 신호 없이 페이지 쪽이 늘 돕니다. 한 번 놓친 신호 때문에 `t` 가 실행 중에도
  남는 일이 없게 하려는 것입니다.
- 확장을 끄면(`release`) `vanilla`·`forced`·`swapGone` 을 지웁니다. 다시 켜면 tessvm 으로
  시작하고, `$VANILLA` 작품은 플레이어가 다시 엔트리로 보냅니다. 새로 들어온 페이지도 tessvm 입니다.

### `$` 변수 공유 확장 — 대리 `window.Entry`

작품의 `$` 변수·리스트를 다른 사람과 실시간으로 나누는 다른 확장이 있습니다(작품은
`$확장프로그램` 변수로 그 확장이 있는지 봅니다). 그 확장은 작품 페이지 최상위 문서에
스크립트를 넣고 125ms 마다 `window.Entry` 를 들여다봅니다. 그래서 바닐라로 넘기지 않고,
tessvm 이 그 모양만 갖춘 대리 객체를 내줍니다(`entry-bridge.ts`).

| 그 확장이 읽고 쓰는 것                         | 대리 객체                                               |
| ---------------------------------------------- | ------------------------------------------------------- |
| `variableContainer.variables_[].{id_, name_, value_, setValue}` | vm 변수를 감싼 뷰(일반·슬라이더)            |
| `variableContainer.lists_[].{id_, name_, array_}` (읽기·대입)   | getter/setter — 대입은 리스트를 통째로 바꿈 |
| `variableContainer.functions_[id].{content, paramMap}`, `getFunction` | 엔트리 원본의 정의 머리(`type`·`params` 만, 그 순서) |
| `block['func_<id>'].func` 를 감쌈              | 호출마다 `this = {values: 평가한 인자}` 로 부름          |
| `engine.state` · `toggleRun` · `toggleStop` 을 감쌈 | `vm.state`, 플레이어의 시작·정지가 이 토글을 거침  |
| `projectId`                                    | 작품 id                                                 |

- **언제**: 원본 작품에 `$확장프로그램` 변수나 `$` 로 시작하는 함수가 있을 때만. 이미
  `window.Entry` 가 있으면 덮지 않습니다. 플레이어가 사라지면 지웁니다.
- **함수 이름**: Tess 이름에는 `$` 가 들어갈 수 없어 디컴파일·컴파일을 지나면 `$입장` 이
  `입장` 이 됩니다(변수는 `as "$…"` 로 이름이 남음). 그래서 이름·`paramMap` 은 원본 작품의
  함수에서 읽고, 지은 함수와는 **순서로** 짝짓습니다(`pairFunctions`; 개수가 다르면 글자·숫자만
  남긴 이름으로). id 는 지은 쪽 것을 씁니다 — 호출 보고가 그 id 로 오기 때문입니다.
- **호출 보고**: `boot({ reportCalls })` → `VmOptions.reportCalls`(함수 id 집합). 코드 생성은
  그 함수의 호출만 인자 배열을 `O.funcCall(id, [...])` 로 감싸 `vm.onFunctionCall` 을 부르고
  같은 배열을 그대로 넘깁니다. 집합이 비면 생성되는 코드는 예전과 같습니다.
- **멈춰 있을 때 쓴 값**: 엔트리는 실행을 시작할 때 스냅숏을 뜨므로, 멈춰 있는 동안 그 확장이
  넣은 `$확장프로그램 = 1` 이 실행에도 그대로 있습니다. tessvm 은 불러올 때 뜬 스냅숏으로
  시작하므로, 대리 객체는 멈춰 있을 때 `Variable.setStartValue`·`setStartArray` 로 값과
  스냅숏을 함께 바꿉니다.
- **값의 형**: `null` 은 빈 글자, 불리언 등은 글자로 넣습니다(vm 의 값은 글자·수뿐).
- 그 확장의 "실행기가 교체됨" 안내는 `.tessvm-host[data-tessvm-project]` 를 찾는데, 우리 마운트
  지점은 `.tess-host[data-tess-project]` 라 걸리지 않습니다.

확인: 그 확장의 데모 작품에서 두 확장을 함께 띄워, 멈춤 상태에서 `$확장프로그램 = 1`,
함수 세 개·엔진 토글 감싸짐, 시작하면 `$입장` 으로 방에 들어가 `$방인원수 = 1`·"방 찾는 중",
정지하면 퇴장(`$방인원수 = 0`, 연결 상태 `끊김`)까지 엔트리와 같게 흘렀습니다.

## 6. 빌드 — 번들러 없이

`build.ts` 는 세 진입점(`content.ts`·`page/main.ts`·`popup/popup.ts`)에서 임포트를 따라가며
`stripTypeScriptTypes` 로 타입만 지우고, 임포트 주소를 각 파일이 놓인 자리로 고쳐 씁니다.
파일이 1:1 로 남아서 개발자 도구에서 본 위치가 저장소의 위치와 같습니다 — 실행 서버가
`.ts` 를 그대로 내보내는 것과 같은 방식입니다(AI_TESSVM.md 의 `src/node/server.ts`).

```
packages/tessvm/src/web/boot.ts   →  dist/vendor/tessvm/web/boot.js
packages/{core,parser,compiler,decompiler}/…
                                  →  dist/vendor/tess/<패키지>/…
packages/extension/src/page/…     →  dist/page/…
packages/extension/src/content.ts →  dist/content.js  (의존성까지 이어 붙인 클래식 스크립트)
pixi.js                           →  dist/vendor/pixi.mjs        (pixi.min.mjs)
chevrotain                        →  dist/vendor/chevrotain.mjs  (chevrotain.min.mjs)
```

`@tess/<패키지>` 같은 맨 이름은 그 패키지의 `index.ts` 로, `chevrotain`·`pixi.js` 는
vendor 의 esm 묶음으로 고쳐 씁니다. 확장이 파서·컴파일러·디컴파일러를 싣게 되면서
그 세 패키지에서 노드에 매인 부분을 갈라 냈습니다(AI_README.md).

- `@tess/compiler` 는 파일을 `CompilerHost`(`resolve`·`isFile`·`readFile`·`readText`)
  로만 읽습니다. 패키지 진입점이 노드 구현을 끼워 주고, 브라우저는 아무것도 없는
  기본 구현을 씁니다 — `use` 도 파일에서 재는 크기도 쓰지 않으니 그것으로 충분합니다.
- `@tess/decompiler` 의 `.ent` 읽기와 엔트리 기본 모양 찾기는 `src/node.ts` 로 나갔고,
  나머지는 `Uint8Array` 와 `TextDecoder` 만 씁니다.
- `@tess/parser` 의 코드 프레임은 `@babel/code-frame` 대신 `src/parser/frame.ts` 로
  직접 그립니다.

빌드가 끝나기 전에 세 가지를 확인합니다. 셋 다 **설치할 때가 아니라 쓸 때** 조용히
터지는 것들이라 빌드에서 잡습니다.

| 검사            | 무엇을 막나                                                         |
| --------------- | ------------------------------------------------------------------- |
| `new Function`  | 내용 스크립트에 모듈 문법이 남아 아무 줄도 실행되지 않는 것         |
| `checkLinks`    | 고쳐 쓴 임포트 주소가 없는 파일을 가리키는 것                       |
| `checkManifest` | 매니페스트가 없는 파일을 가리키는 것 (파이어폭스는 설치를 거부한다) |

번역 파일(`_locales`)은 두지 않습니다. 문구가 하나뿐이라 `default_locale` 을 두면
얻는 것 없이 "폴더를 읽을 수 있어야 설치된다" 는 조건만 늘어납니다.

### 브라우저마다 다른 묶음

`browser_specific_settings.gecko` 는 파이어폭스의 키입니다. 크롬은 모르는 키이고
웹스토어는 올릴 때 매니페스트를 검사하므로, 빌드가 **같은 파일 위에 매니페스트만 바꿔
가며** 두 번 묶습니다.

| 파일                          | 매니페스트                        |
| ----------------------------- | --------------------------------- |
| `tessvm-extension.zip`        | `browser_specific_settings` 있음  |
| `tessvm-extension-chrome.zip` | 그 키를 뺀 것                     |

`dist/` 에는 크롬 쪽이 남습니다 — 압축해제 상태로 로드하는 것이 크롬이기 때문입니다.

**`data_collection_permissions` 는 AMO 가 요구합니다.** 없으면 등록이
`The "data_collection_permissions" property is missing.` 로 막힙니다. 이 확장은 개발자나
제3자에게 아무것도 보내지 않으므로 `required: ["none"]` 입니다 — `none` 은 다른 값과 같이
쓸 수 없습니다. 확장이 부르는 곳은 작품을 읽는 `/graphql/SELECT_PROJECT` 와 공유·실시간
변수의 웹소켓 두 군데뿐이고, 둘 다 playentry 가 알려 준 playentry 자신의 주소입니다.
아이디·닉네임도 페이지에서 읽어 작품의 블록에 답하는 데만 쓰고 밖으로 나가지 않습니다.
`browser_specific_settings` 안에 있으므로 크롬 쪽 묶음에서는 알아서 빠집니다. 파이어폭스
140 부터 읽는 키지만 모르는 키는 그냥 넘어가므로 `strict_min_version` 은 그대로 둡니다.

**웹스토어에 올리는 것은 zip 입니다. crx 는 올릴 수 없습니다** — 웹스토어가 zip 을 받아
자기 키로 서명해 crx 를 만들어 배포합니다. crx 는 스토어를 거치지 않고 직접 나눠 줄 때만
씁니다.

`--crx` 를 주면 `pack.ts` 가 CRX3 로 묶습니다.

```
"Cr24" · 버전 3 · 헤더 길이 · CrxFileHeader(protobuf) · zip
```

서명은 `"CRX3 SignedData\0"` + 헤더 길이(LE 4바이트) + `signed_header_data` + zip 전체를
RSA PKCS#1 v1.5 SHA-256 으로 서명한 값입니다. 헤더에 쓰는 필드가 전부 길이 붙은
바이트열이라 protobuf 라이브러리 없이 varint 몇 줄로 씁니다. **확장 id 는 공개키의
SHA-256 앞 16바이트**이므로 `crx-key.pem` 을 잃으면 id 가 바뀝니다 — 키는 처음 한 번만
만들고 그대로 둡니다(`.gitignore` 에 있습니다).

### `fileurl` 은 믿지 않는다

모양·소리 주소는 작품 데이터 안에 들어 있어서 **작성자가 아무 데나 겨눌 수 있습니다.**
남의 호스트를 적어 두면 그 작품을 연 사람의 브라우저가 그리로 요청을 보내고, 같은
출처를 적어 두면 그 사람의 쿠키가 함께 갑니다.

그래서 `entry-project.ts` 는 `fileurl` 이 **playentry 와 같은 출처일 때만** 그대로 쓰고,
아니면 엔트리가 하는 것처럼 `filename` 으로 주소를 다시 만듭니다. `filename` 도 경로의
일부가 되므로 영숫자만 받고, 소리의 `ext` 도 마찬가지입니다.

## 7. 확인한 것

실제 playentry 작품(`무한의계단` 77개 오브젝트, `감옥탈출` 167개·글상자 13개)을 엔트리
서버의 에셋 그대로 돌려 확인했습니다.

- 60fps 로 정확히 60틱, 못 도는 블록 없음(AI 블록 셋은 건너뜀), 실행 중 오류 없음
- 그림·소리 주소 모두 200, 글상자가 엔트리 웹폰트로 그려짐
- 시작·일시정지·이어서 하기·정지, 좌표 표시, 부스트 스위치, 오류 줄 동작
- 마운트 지점이 엔트리 iframe 과 같은 자리·같은 크기(792×495), 페이지 레이아웃 변화 없음

빌드된 `dist/content.js` 자체도 브라우저가 읽는 방식 그대로 — 클래식 스크립트로, 확장
API 만 흉내 낸 채 — 작품 페이지와 같은 모양의 문서에 걸어 확인했습니다.

- 엔트리 실행기(`/iframe/…`) 요청 **0건**, 프레임은 `about:blank` 에 `visibility: hidden`
- 끄면 원래 주소가 돌아오고 그때 처음 요청이 나감, 다시 켜면 도로 비워지고 실행기가 붙음

자동화된 클릭에는 사용자 제스처가 없어 `requestFullscreen` 이 거부되므로, 전체화면만
손으로 확인해야 합니다(`document.fullscreenEnabled` 는 참). 파이어폭스는 이 환경에
설치되어 있지 않아 직접 띄워 보지 못했습니다.

## 로고

원본은 `assets/logo/` (`app-icon.svg` 초록 바탕 + 흰 마크, `mark-green.svg`, `mark-white.svg`). viewBox 200, 마크는 `translate(0 -7)` 후 x 36–164, y 29–171.

| 쓰이는 곳 | 형태 |
| --- | --- |
| 확장 툴바 아이콘 (`icons.ts`) | t 네모. 각진 정사각형 안에 워드마크의 소문자 t. 글리프 좌표(t 는 x 8–52, y 24–100, 획 12, 열린 끝 butt, 꺾임 round)에서 네모는 x −14–74, y 18–106. 타일 여백 1/16. t 중심선은 선분(발 베지어 16분할)으로 두고 거리 ≤ 6 이면 t. 켜짐 `icon-N.png` (네모 `#16d799`, t `#10231c`), 꺼짐 `icon-off-N.png` (네모 `#cbd0c4`, t `#5e6b62`, t 가 줄기 발 (26,100) 을 축으로 −12° 기움 — 표본점을 역회전해 판정). 원형으로 잘리는 경우는 고려하지 않음. |
| 툴바 아이콘 상태 (`background.ts`) | `action.setIcon` 으로 `enabled` 를 따른다. `storage.onChanged`(local), `runtime.onStartup`/`onInstalled`, 작업자 로드 때 맞춘다. setIcon 은 브라우저 세션을 넘기지 못하므로 시작 때 다시 설정. |
| 확장 팝업 `.brand-mark` | 인라인 SVG 로 `t 네모 + essvm` (viewBox `0 16 416 92`, 글자 칸 60, m 칸 84). 켜짐: 네모 `--accent`. 꺼짐(`body.is-off`): 네모 `--off`, 글자 `--muted`, t 는 `rotate(-12deg)` (`transform-box: fill-box`, 원점 40.91% 108.57% = (26,100)). |
| tessblock 상단바 | `LogoMark` (`ui/icons.tsx`), 초록 타일 `#16d799` 위 흰 마크. 파비콘은 `public/favicon.svg` |
| player 내보내기 HTML | `template.ts` 의 `FAVICON` data URI |
| VS Code 확장 | `icons/icon.png` (256px, `app-icon.svg` 래스터, 고정 파일), 언어 파일 아이콘 `icons/tess-file.svg` |

### 크롬 웹스토어 이미지 (`packages/extension/store/`)

| 파일 | 용도 |
| --- | --- |
| `icon-128.png` | 스토어 아이콘 (`dist/icons/icon-128.png` 복사본) |
| `screenshot-1-1280x800.png` | 스크린샷 1: 대표 이미지 — 로고, "엔트리 작품을 더 빠르게", "쾌적한 환경에서 작품을 즐기세요" + 기울인 "별 모으기" 실행 화면 |
| `screenshot-2-1280x800.png` | 스크린샷 2: "번거로운 준비 없이" / "복잡한 건 신경 쓰지 마세요" + 붓으로 그린 3D 도넛 작품 실행 화면 |
| `screenshot-3-1280x800.png` | 스크린샷 3: "필요한 건 단추 하나" / "원하는 대로 설정하고, 정보를 관리하세요" + 기능 세 줄(켜고 끄기는 한 번에 · 내 취향대로 · 기록은 소중하게) + 저장 데이터가 있는 설정 창 |
| `promo-small-440x280.png` | 작은 프로모션 타일: t 네모 로고 + 문구 (스크린샷과 별도 칸) |
| `promo-marquee-1400x560.png` | 마키 프로모션 타일: 스크린샷 1과 같은 구성(로고, "엔트리 작품을 더 빠르게", "쾌적한 환경에서 작품을 즐기세요", 기울인 실행 화면) (스크린샷과 별도 칸) |

타일·스크린샷은 스토어 요구대로 알파 채널 없는 24비트 PNG. 배경은 종이 `#fbfaf4`(모서리에 민트·노랑 옅은 번짐), 글꼴은 Pretendard ExtraBold, 강조는 민트 형광펜. 빌드 산출물(zip/crx)에는 들어가지 않는다.

실행 화면은 실제 확장 실행기(`dist/page/player.js` 의 `mountPlayer`)로 찍는다. 엔트리 사이트·캐릭터는 쓰지 않고, 직접 그린 svg 모양(배경·주인공·별·구름·점수판)과 글상자로 된 Tess 데모 작품 "별 모으기"와, 붓 블록만으로 도넛(24×12 격자)을 매 프레임 다시 그리는 "붓으로 그린 도넛"을 컴파일해 graphql 응답만 가짜로 넣는다. 에셋은 `/uploads/<2>/<2>/image/<filename>.svg` 경로에 둔다. 엔트리는 오브젝트 목록의 앞쪽을 위에 그리므로 배경은 마지막 오브젝트다. 설정 창은 `chrome` 을 가짜로 둔 팝업에 `store-db.js` 의 `writeWork` 로 저장 데이터를 미리 넣고 찍는다. 캡처는 2배로 찍어 1배 레이아웃에 줄여 넣는다. 도넛은 반복 블록이 한 바퀴마다 프레임을 넘기므로 `한칸()` 을 두 배씩 겹쳐 부르는 함수(1024칸)로 한 프레임에 그리고, 먼 쪽 선을 먼저(옅고 가늘게) 그린 뒤 가까운 쪽 선을 그린다.

# 독서 캘린더 (Notion × 책 검색 × Cloudflare Pages)

책 표지의 대표색으로 칠해진 색 띠가 날짜를 가로질러 이어지는 독서 캘린더입니다.
노션 데이터베이스와 양방향으로 연동돼요.

## 기능
- 설정에서 노션 API 키를 붙여넣으면 데이터베이스 목록을 불러오고, 그중 하나를 선택
- 날짜 / 작가 / 장르 / 띠 색상 속성을 데이터베이스 속성에 연결
- 빈 날짜 클릭 → 책 검색 → 노션에 페이지 생성 (작가·장르 속성, **페이지 커버 + 본문 첫 이미지로 표지**)
- 표지에서 대표색을 추출해 사각형 색 띠로 표시 (이틀 이상이면 주를 넘어 이어짐)
- 띠 오른쪽 끝에 표지 썸네일이 붙고, 썸네일을 누르면 해당 노션 페이지가 새 탭으로 열림 (띠 본문을 누르면 상세 창)
- 띠를 끌어서 날짜 이동, 띠 양 끝을 끌어서 기간 조절 → 노션에 즉시 저장

## 배포 (GitHub → Cloudflare Pages)
1. 이 폴더 전체를 GitHub 저장소에 올립니다.
2. Cloudflare 대시보드 → Workers & Pages → Create → Pages → Connect to Git
3. 빌드 설정: Framework preset `None`, Build command 비움, Build output directory `public`
4. Deploy. `functions/` 폴더는 자동으로 Pages Functions로 배포되어 `/api/*` 프록시가 됩니다.
5. 배포된 주소에 접속해 설정에서 키를 붙여넣으세요.

(선택) 키를 브라우저에 두기 싫다면 Pages → Settings → Environment variables 에 `NOTION_TOKEN` 을 넣으세요.
설정의 노션 키 칸을 비워 두면 서버 값을 사용합니다.

## 로컬 실행
    npx wrangler pages dev public

## 노션 준비
1. https://www.notion.so/my-integrations 에서 Internal Integration 생성 → 키 복사
2. 사용할 데이터베이스 페이지 우측 상단 ··· → Connections → 만든 통합 추가
3. 데이터베이스에는 날짜(Date) 속성이 필요합니다. 작가·장르는 텍스트/선택/다중선택, 색상은 텍스트 속성이면 됩니다.

## 책 정보 소스
설정 > 책 정보에서 고릅니다.

1. **예스24 Open API** (기본) — https://developers.yes24.com 에서 발급받은 키를 설정에 붙여넣으면 됩니다.
   - `GET https://apis.yes24.com/v1/goods/itemList`, 헤더 `X-Api-Key` 로 호출합니다. (Functions가 대신 호출하므로 CORS 문제 없음)
   - 가져오는 값: 제목, 작가, 표지, 예스24 상품 링크.
   - **장르**: 상품 검색 응답에 장르(카테고리) 필드가 없습니다. 책을 고르면 예스24 상품 페이지에서 카테고리를 읽어 채우고(비공식, 실패하면 빈칸),
     추가 창의 장르 칸에서 직접 고칠 수 있습니다.
   - 키를 서버에 두려면 Pages 환경변수 `YES24_API_KEY` 를 사용하세요(설정의 키 칸을 비워 두면 서버 값 사용).
   - API 키는 본인 서비스에서만 사용하세요(공동 사용 금지).
2. **예스24 검색 페이지** — 키 없이 페이지를 읽어 오는 비공식 방식 (페이지 구조가 바뀌면 깨질 수 있음)
3. **알라딘** — TTB 키 사용

## 보안 메모
- API 키는 이 브라우저의 localStorage에만 저장되고, 요청 때 헤더로 Functions에 전달됩니다.
- 이미지 프록시는 예스24/알라딘/노션 등 허용된 도메인만 가져옵니다.

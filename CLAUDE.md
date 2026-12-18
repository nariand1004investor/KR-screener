# CLAUDE.md

Claude Code 작업 지침서 — **국내 상장기업 스크리너 (`KR-screener`)**

## 1. 프로젝트 개요
- **서비스 / 배포 URL**: 국내 상장기업 재무·시세 스크리너 (`https://kr-screener-nine.vercel.app`)
- **Vercel 프로젝트**: `wise-investing/kr-screener` (서울 리전 `icn1` 고정 — `vercel.json` 및 모든 API `preferredRegion`)
- **기술 스택**: Next.js 16 (`16.5.0`, `--webpack`), React 19 (`19.3.1`), TypeScript 5.8, Tailwind CSS 4, Supabase (`@supabase/supabase-js` `2.120.1`), ExcelJS (`4.4.0`), Radix HoverCard (`@radix-ui/react-hover-card`), Recharts, Python 3.12 데이터 파이프라인
- **상세 기술 문서**: 디렉토리 맵, 데이터 파이프라인, API 전체 명세, 프론트엔드 설계 패턴, Supabase 스키마 상세는 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 참조. Next.js 16 변경점 확인 시 `node_modules/next/dist/docs/`를 먼저 읽는다.

## 2. 필수 개발·검증 명령어 (`package.json` 기준)
```bash
npm install               # Node 의존성 설치
npm run dev               # 로컬 개발 서버 (next dev --webpack)
npm run build             # TypeScript 검사 + 프로덕션 빌드 (next build --webpack)
npm run start             # 프로덕션 서버 실행 (next start)
npm run lint              # ESLint 검사 (next lint)
npm run update:market     # 시세 갱신 + JSON 재추출 (03_update_market_data.py && 04_export_screener_json.py)
```
- **CI 시세 단독 갱신**: `python scripts/05_refresh_market_in_json.py` (SQLite·`DART_API_KEY` 없이 `public/data/kr_screener.json` 직접 갱신)
- **로컬 관리자 API/UI 안전 검증**: 운영 DB 오염을 막기 위해 임시 `ADMIN_SECRET`을 프로세스 환경 변수로만 주입해 실행한다:
  - PowerShell: `$env:ADMIN_SECRET = "local-verify-only"; npx next start -p 3099`

## 3. 핵심 구조 및 API 라우트 포인터
- **메인 스크리너 (`/`)**:
  - `src/app/page.tsx` → `src/components/ScreenerClient.tsx`
  - 정적 데이터: `public/data/kr_screener.json` (시세·재무), `public/data/kr_company_descriptions.json` (기업 개요)
  - 호버/필터/노트 컴포넌트: `PriceHistoryCard.tsx`, `CompanyHoverCell.tsx`, `MetricHoverCell.tsx`, `MetricHistoryChart.tsx`, `DividendHoverCell.tsx`, `ColumnFilterPopover.tsx`, `TickerNotePopover.tsx`
  - 유틸: `src/lib/format.ts` (한국식 조/억/만 포맷), `src/lib/notes.ts` (`localStorage` 키 `kr_screener_notes_v1`)
- **관리자 대시보드 (`/admin`)**:
  - `src/app/admin/page.tsx` (`searchParams.tab` SSR 파싱) → `AdminDashboardClient.tsx` (`overview` | `stocks` | `logs` 3탭 + `?tab=` 동기화)
  - 하위 탭/드로어: `AdminStocksTab.tsx`, `AdminStockDetailDrawer.tsx`, `AdminDownloadLogsTab.tsx`, `src/lib/admin-format.ts`
- **API 라우트 (`src/app/api/**`, 모두 `runtime = "nodejs"`, `preferredRegion = "icn1"`)**:
  - `GET /api/price-history`: 네이버 월봉 수정주가 (`fchart` 1차 → `siseJson` 폴백, `s-maxage=21600`)
  - `GET /api/financials/excel`: OpenDART 10개년 재무제표 ExcelJS 생성 (`maxDuration = 60`, `no-store`)
  - `GET /api/financials/quota`: 일일 30회 다운로드 한도 조회 (`no-store`)
  - `POST /api/analytics/visit`: 일별 방문자/PV 집계 (`no-store`)
  - `POST|DELETE /api/admin/auth`: `ADMIN_SECRET` 검증 및 `kr_admin_session` HttpOnly 쿠키 발급/삭제
  - `GET /api/admin/summary`: 관리자 배지용 요약 (비인증 시 콘솔 401 방지를 위해 `200 { authenticated: false }` 반환)
  - `GET /api/admin/stats`: 전체 요약·시계열·TOP 20·최근 30건 (`401` 인증 필수, `no-store`)
  - `GET /api/admin/stocks`: 전체 종목별 통계 + CSV 내보내기 (`kr_get_stock_download_stats` RPC 1차 → 폴백 집계 `rpcMode: false`)
  - `GET /api/admin/stocks/[ticker]`: 단일 종목 일별 추이 및 최근 20건 (`401` 인증 필수, `no-store`)
  - `GET /api/admin/downloads`: 전체 다운로드 로그 검색·기기 필터 + 최대 5,000건 CSV 내보내기
- **핵심 백엔드 라이브러리 (`src/lib/**`)**:
  - `dart/`: `client.ts`, `fetcher.ts` (2015년 이후 동시성 3), `normalizer.ts`, `cached-financials.ts` (`unstable_cache` v4, 24h)
  - `excel/builder.ts`: ExcelJS 워크북 생성 (`next.config.ts`의 `serverExternalPackages: ["exceljs"]` 필수)
  - `rate-limit/download-quota.ts`: KST 00:00 리셋 일일 30회 한도 (Upstash Redis 1차 / HMAC 서명 쿠키 `dart_dl_quota` 폴백)
  - `admin-auth.ts`, `analytics.ts`, `supabase-admin.ts`
- **데이터베이스 & CI**:
  - `supabase/kr_analytics_setup.sql`, `supabase/kr_analytics_stock_detail.sql`
  - `.github/workflows/update-kr-market.yml` (평일 자동 시세 갱신)
- **Python 데이터 파이프라인 (`scripts/`, `requirements.txt`)**:
  - `01_build_master.py`: OpenDART `corpCode.xml` + KRX KIND → `data/kr_master.json`
  - `02_sync_dart_sqlite.py` (+ `dart_normalizer.py`): 10~11개년 재무제표 → `data/kr_financials.db`
  - `03_update_market_data.py`: 네이버/다음 시세 수집 → `data/kr_market_latest.json`
  - `04_export_screener_json.py`: 마스터·시세·DB 병합 → `public/data/kr_screener.json`
  - `05_refresh_market_in_json.py`: CI용 `public/data/kr_screener.json` 단독 시세 갱신
  - `06_build_company_descriptions.py`: 다음/네이버 기업 개요 → `public/data/kr_company_descriptions.json`

## 4. 환경 변수 키 (실제 값 출력·커밋 금지, `.env.example` 참조)
- `DART_API_KEY` *(필수)*: OpenDART API 인증키 (엑셀 다운로드 및 `01`/`02` 스크립트)
- `ADMIN_SECRET` *(관리자 필수)*: `/admin` 로그인 검증 및 `kr_admin_session` 쿠키 서명
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` *(통계 필수)*: 서버 전용 Supabase Admin 연결
- `RATE_LIMIT_SECRET` *(선택)*: 일일 한도 서명 및 `visitor_hash` 일별 솔트 (미설정 시 폴백 키 사용)
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` *(선택)*: IP 기반 글로벌 한도 모드 활성화

## 5. 절대 규칙 (Red Lines — 위반 금지)

### 5-1. 공용 Supabase DB 격리 (`US-screener` 보호)
- 이 프로젝트는 미국 스크리너(`US-screener`)와 **동일한 Supabase 데이터베이스를 공유**한다.
- 반드시 `kr_` 접두사가 붙은 객체만 조회·수정한다:
  - 테이블: `kr_daily_stats`, `kr_visitor_daily_uniques`, `kr_download_events`
  - RPC: `kr_record_visit`, `kr_record_download`, `kr_get_stock_download_stats`
- 접두사 없는 미국 스크리너 객체(`daily_stats`, `download_events`, `visitor_daily_uniques`, `record_*`, `get_top_tickers` 등)는 **절대 조회·수정·삭제하지 않는다**.

### 5-2. 운영 DB 오염 금지 (테스트·검증 시)
- 로컬 `.env.local`이 실운영 Supabase에 연결되어 있으므로 테스트 목적의 가짜 방문/다운로드 `INSERT`나 스키마 변경을 절대 실행하지 않는다.
- 로컬 검증 시 `/` 미인증 접속(방문 기록)이나 `/api/analytics/visit`, `/api/financials/excel` 호출을 피하고, 읽기 전용 조회로 `/admin`·`/api/admin/*`만 검증한다.

### 5-3. `git push` 전 `git pull --rebase` 필수
- GitHub Actions(`.github/workflows/update-kr-market.yml`)가 평일 장 마감 후 이중 크론(`43 7 * * 1-5`, `17 9 * * 1-5` UTC = 16:43 / 18:17 KST)으로 `public/data/kr_screener.json`을 `origin/main`에 자동 커밋·푸시한다.
- 원격 충돌 및 non-fast-forward 거절을 막기 위해 **`git push` 전에 반드시 `git pull --rebase`를 실행**한다.

### 5-4. 보안·프라이버시·CSV 방어
- 모든 `/api/admin/*` 라우트는 `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`와 `isAdminRequest` 인증(`401`)을 유지한다(`/api/admin/summary` 예외 제외).
- 응답 JSON/CSV에 `visitor_hash`를 절대 포함하지 않는다.
- CSV 내보내기(`/api/admin/stocks`, `/api/admin/downloads`)는 UTF-8 BOM(`\uFEFF`)과 수식 인젝션 방어(`=`, `+`, `-`, `@`, `\t`, `\r` 시작 셀 앞에 `'` 부착)를 유지한다.
- `.env`, `.env.*` 파일을 읽거나 값을 출력·커밋하지 않는다(`SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SECRET`, `DART_API_KEY` 노출 금지).

### 5-5. 핵심 기능 장애 격리
- `recordVisitSafely`와 `recordDownloadSafely`(`src/lib/analytics.ts`)는 내부 `try/catch`로 감싸 Supabase 장애·타임아웃·미설정 시에도 메인 스크리너 조회와 10개년 엑셀 다운로드(`/api/financials/excel`)가 **절대 중단·실패하지 않도록** 유지한다.
- `getDownloadQuota` / `/api/financials/quota` 역시 Upstash 장애 시 서명 쿠키 모드로 자동 폴백하며, 예외 시에도 잠금(`0/0`) 대신 복구 응답을 반환한다.

### 5-6. 종목코드 검증 예외 규칙
- 국내 상장사 중 영숫자 혼합 6자리 종목코드가 존재한다.
- **관리자 분석/로그 API**(`/api/admin/stocks/[ticker]`, `/api/admin/downloads`): `ADMIN_TICKER_RE = /^[0-9A-Za-z]{6}$/` 허용.
- **네이버 월봉 수정주가 차트**(`/api/price-history` & `PriceHistoryCard.tsx`): `/^\d{6}$/` 숫자 6자리만 허용하고, 비정규 코드는 호버 트리거 없이 정적 셀로 유지한다.

### 5-7. Next.js 16 및 프로젝트 규약
- Next.js 16 App Router의 동적 라우트 `params`와 페이지 `searchParams`는 `Promise`이므로 반드시 `await` 한다.
- `AGENTS.md`의 Next.js 안내 블록은 `next dev`가 생성·갱신하므로 임의로 삭제하지 않는다.
- `kr_download_events` 및 RPC 대량 조회 시 PostgREST 1,000행 기본 상한을 피하기 위해 `.range()` 페이지네이션 루프를 유지한다.

### 5-8. 캐시 · 레이트 리밋 · 호버 카드 규약
- DART 재무제표 캐시(`src/lib/dart/cached-financials.ts`)는 `unstable_cache` 24시간(`86400`s)을 사용하며 스키마 변경 시 `FINANCIALS_CACHE_VERSION`을 올린다.
- 일일 30회 한도는 매일 KST 00:00 리셋되며, Upstash 미설정/장애 시 `dart_dl_quota` HMAC 쿠키로 자동 폴백한다.
- `PriceHistoryCard.tsx`는 모듈 스코프 메모리 캐시·in-flight Promise Map으로 중복 요청을 막고, 모바일(`(hover: none), (pointer: coarse)`)에서는 탭 토글로 동작한다.
- `next.config.ts`의 `/data/:path*` 캐시 헤더(`max-age=300, stale-while-revalidate=3600`)와 `serverExternalPackages: ["exceljs"]`를 유지한다.

## 6. 작업 완료 체크리스트
- [ ] `npm run build` 실행 및 TypeScript/빌드 에러 0건 확인
- [ ] API 수정 시 `runtime = "nodejs"`, `preferredRegion = "icn1"`, `no-store` 헤더, 인증(`401`), 입력 검증(`400`), `visitor_hash` 미노출 확인
- [ ] DB 관련 변경 시 `kr_` 접두사 객체만 사용했는지 및 운영 DB 미오염 확인
- [ ] `git status` 및 `git diff --cached`로 `.env*`·임시 파일·시크릿 미포함 확인
- [ ] 원격 반영 시 `git pull --rebase` 후 `git push` 실행
- [ ] `visitor_hash`가 KST 날짜별로 재생성되므로 다일간 통계는 "일별 순다운로드(당일 중복 제외)" 기준으로 안내한다.

## 7. 인계 기준일 스냅샷 (`2026-12-18 KST`)
- 직전 배포 커밋(`origin/main`): `410ecc4` — `supabase/kr_analytics_stock_detail.sql` 운영 DB 적용 및 라이브 `/api/admin/stocks` `rpcMode: true` 검증 완료.
- 로컬 인수인계 문서 커밋 후 원격 반영이 필요하면 `git pull --rebase && git push`로 푸시한다.

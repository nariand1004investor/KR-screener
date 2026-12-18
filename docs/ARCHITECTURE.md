# KR-screener 기술 아키텍처 및 인수인계 문서

> 기준일: `2026-12-18 (KST)` · 운영 URL: `https://kr-screener-nine.vercel.app` · Vercel: `wise-investing/kr-screener` (`icn1`)

---

## 1. 디렉토리 맵

| 경로 | 역할 |
|---|---|
| `src/app/page.tsx`, `layout.tsx`, `globals.css` | 루트 레이아웃, Pretendard 폰트, 메인 스크리너 진입점 (`/`) |
| `src/app/admin/page.tsx` | `/admin` 서버 페이지 (`searchParams.tab` 파싱, 쿠키 인증 상태 SSR 전달) |
| `src/app/api/**` | Next.js App Router Route Handlers (총 10개 라우트, 모두 `nodejs` + `icn1`) |
| `src/components/ScreenerClient.tsx` | 메인 스크리너 UI (테이블, 필터/정렬, 노트 백업, DART 엑셀 모달, 관리자 요약 배지) |
| `src/components/PriceHistoryCard.tsx` | 10개년 월별 수정주가 호버 카드 (SVG 영역 차트, 캐시, 뷰포트 클램핑) |
| `src/components/CompanyHoverCell.tsx`, `MetricHoverCell.tsx`, `MetricHistoryChart.tsx`, `DividendHoverCell.tsx` | 기업 개요 호버, 10년 재무 추이 미니 차트 호버, 배당 이력 호버 |
| `src/components/ColumnFilterPopover.tsx`, `TickerNotePopover.tsx` | 컬럼별 수치/범주 필터 팝오버, `localStorage` 종목 메모/상태 팝오버 |
| `src/components/AdminDashboardClient.tsx` | `/admin` 인증 게이트 + 3탭(`overview` / `stocks` / `logs`) 컨테이너 + URL 동기화 |
| `src/components/AdminStocksTab.tsx`, `AdminStockDetailDrawer.tsx`, `AdminDownloadLogsTab.tsx` | 종목별 집계 차트/테이블, 우측 상세 드로어, 다운로드 이벤트 로그 뷰어 |
| `src/lib/dart/` | OpenDART API 클라이언트(`client.ts`), 10년 수집기(`fetcher.ts`), 정규화(`normalizer.ts`), 24h 캐시(`cached-financials.ts`), 타입(`types.ts`) |
| `src/lib/excel/builder.ts` | ExcelJS 기반 10개년 재무제표 워크북(요약/BS/IS/CF 시트) 생성기 |
| `src/lib/rate-limit/download-quota.ts` | 일일 30회 다운로드 한도 관리 (Upstash Redis 1차 + HMAC 서명 쿠키 폴백) |
| `src/lib/admin-auth.ts`, `analytics.ts`, `supabase-admin.ts`, `admin-format.ts` | 관리자 HMAC 세션 쿠키 인증, KST 날짜/CSV/방문·다운로드 기록, Supabase Admin 클라이언트 |
| `src/lib/format.ts`, `notes.ts` | 한국식 금액(조/억/만) 포맷터, `localStorage` 노트 CRUD 및 JSON 병합/백업 |
| `src/types/screener.ts`, `analytics.ts` | 스크리너·주가 이력·관리자 통계 전역 TypeScript 인터페이스 |
| `public/data/kr_screener.json`, `kr_company_descriptions.json` | 정적 스크리너 시세·재무 데이터셋 및 기업 개요 JSON (`next.config.ts`에서 캐시 헤더 제어) |
| `scripts/01~06*.py`, `dart_normalizer.py` | 마스터 구축, DART SQLite 동기화, 시세 수집, JSON 내보내기, 일일 시세 갱신, 기업 개요 수집 |
| `supabase/kr_analytics_setup.sql`, `kr_analytics_stock_detail.sql` | 통계 테이블 3종, 인덱스 4종, RLS, RPC 3종 SQL 정의 |
| `.github/workflows/update-kr-market.yml` | 평일 장 마감 후 `kr_screener.json` 자동 시세 갱신·커밋·푸시 워크플로우 |
| `next.config.ts`, `vercel.json`, `AGENTS.md` | `exceljs` 서버 번들 제외, `/data/*` 캐시 헤더, Vercel 서울 리전(`icn1`), Next.js 16 에이전트 규칙 |

---

## 2. 데이터 파이프라인 (시세 · 재무 · 레이트 리밋)

### 2-1. 정적 스크리너 데이터 구축 및 일일 자동 갱신
1. **초기/전체 재구축 (로컬 Python 파이프라인)**:
   - `scripts/01_build_master.py`: OpenDART `corpCode.xml` + KRX KIND 매핑으로 `data/kr_master.json` 생성 (우선주·스팩·외국주·리츠 제외, 금융주 `is_financial` 태깅)
   - `scripts/02_sync_dart_sqlite.py` (+ `scripts/dart_normalizer.py`): 10~11개년 사업보고서(`fnlttSinglAcntAll.json`, CFS 우선/OFS 폴백)를 `data/kr_financials.db` SQLite에 적재
   - `scripts/03_update_market_data.py`: 네이버 모바일 시세 API(1차) + 다음 금융 시총 API(폴백)로 `data/kr_market_latest.json` 생성
   - `scripts/04_export_screener_json.py`: 마스터 + 시세 + SQLite를 병합해 `public/data/kr_screener.json` 생성 (`npm run update:market`은 03 + 04 실행)
   - `scripts/06_build_company_descriptions.py`: 다음 금융 + 네이버 WiseReport에서 기업 개요를 수집해 `public/data/kr_company_descriptions.json` 생성
2. **GitHub Actions 평일 자동 갱신 (`.github/workflows/update-kr-market.yml`)**:
   - **이중 크론 스케줄**: 월~금 `43 7 * * 1-5` (16:43 KST) 및 `17 9 * * 1-5` (18:17 KST) UTC + 수동 `workflow_dispatch`
   - **동시성 제어**: `concurrency: { group: update-kr-market, cancel-in-progress: false }`
   - **동작**: `ubuntu-latest` + Python 3.12 환경에서 `DART_API_KEY`나 `data/kr_financials.db` 없이 `scripts/05_refresh_market_in_json.py`만 단독 실행해 `price`, `marketCap`, `per`, `pbr`, `dividendYield`, `rank`, `tradeDate`, `updatedAt`을 갱신한 뒤 변경분이 있으면 `public/data/kr_screener.json`을 `main`에 직접 커밋·푸시한다.
3. **정적 JSON HTTP 캐시 (`next.config.ts`)**:
   - `/data/:path*` 경로에 `Cache-Control: public, max-age=300, stale-while-revalidate=3600` 헤더 적용.

### 2-2. 온디맨드 10개년 DART 재무제표 엑셀 생성 및 레이트 리밋
1. **요청 흐름 (`/api/financials/excel`)**:
   - 파라미터 검증(`corpCode` 8자리 숫자, `fsDiv/fsMode` `AUTO|CFS|OFS`, `unit` `1|1000000|100000000`, `order` `asc|desc`)
   - `getDownloadQuota(request)`로 일일 한도(30회) 확인 → 초과 시 `429`
   - `getCachedFinancials(corpCode, fsMode)` (`src/lib/dart/cached-financials.ts`): `unstable_cache` (`["dart-financials", "v4"]`, `revalidate: 86400`)로 24시간 캐시. 내부 `fetchTenYearFinancials`는 최소 연도 2015년부터 동시성 3 제한으로 OpenDART 호출 (`DART_API_KEY` 사용).
   - `buildFinancialsWorkbook` (`src/lib/excel/builder.ts`): `next.config.ts`의 `serverExternalPackages: ["exceljs"]` 설정을 통해 서버에서 `.xlsx` 버퍼 생성
   - `consumeDownloadQuota(request)` 차감 후 `await recordDownloadSafely(...)`로 통계 비차단 기록
2. **일일 다운로드 한도 (`src/lib/rate-limit/download-quota.ts`)**:
   - 일일 30회 제한, 매일 KST 00:00 리셋(`getKstQuotaWindow`)
   - **1차(Upstash Redis)**: `UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN`이 설정되면 IP SHA-256 해시 키(`dart:dl-quota:{dateKey}:{ipHash}`)에 대해 파이프라인 `INCR` + `EXPIREAT` 실행 (5초 타임아웃)
   - **폴백(서명 쿠키)**: Upstash 미설정 또는 장애 시 HMAC-SHA256 서명된 `HttpOnly; SameSite=Lax` 쿠키 `dart_dl_quota` 모드로 자동 전환 (`RATE_LIMIT_SECRET` → `DART_API_KEY` 순으로 키 사용)

---

## 3. API 라우트 전체 명세

> 모든 API 라우트는 `export const runtime = "nodejs";` 및 `export const preferredRegion = "icn1";`을 사용한다.

| 경로 | 메서드 | `maxDuration` | 인증 | 캐시 정책 | 데이터 소스 및 폴백 로직 |
|---|---|---|---|---|---|
| `/api/price-history` | `GET` | 15s | 불필요 | 성공 `public, s-maxage=21600, stale-while-revalidate=86400` / 오류 `no-store` | `/^\d{6}$/` 검증. 네이버 `fchart.stock.naver.com` (1차, 타임아웃 8s·재시도 1회) → 빈 결과/오류 시 `api.finance.naver.com/siseJson.naver` (폴백) |
| `/api/financials/excel` | `GET` | 60s | 불필요 (일일 30회 한도) | `no-store` (`buildQuotaHeaders`) | `getCachedFinancials`(OpenDART 24h `unstable_cache`) → ExcelJS 생성 → `consumeDownloadQuota` → `recordDownloadSafely`(실패 무시) |
| `/api/financials/quota` | `GET` | 기본 | 불필요 | `no-store` (`buildQuotaHeaders`) | Upstash Redis(1차) / 서명 쿠키(폴백). 예외 발생 시에도 `200` + 한도 30회 복구 응답 반환 |
| `/api/analytics/visit` | `POST` | 기본 | 불필요 | `no-store` | `recordVisitSafely`: 봇 UA·관리자 세션 제외 후 Supabase `kr_record_visit` 호출 (`try/catch` 무중단) |
| `/api/admin/auth` | `POST`, `DELETE` | 기본 | 비밀번호 검증 / 쿠키 삭제 | `no-store` | `ADMIN_SECRET`과 SHA-256 `timingSafeEqual` 비교 후 HMAC 서명 `kr_admin_session` HttpOnly 쿠키(30일) 발급/삭제 |
| `/api/admin/summary` | `GET` | 기본 | 쿠키 확인 (미인증도 `200`) | `no-store` | 미인증 시 `{ authenticated: false }` (`200`) 반환(콘솔 401 방지). 인증 시 `kr_daily_stats` 오늘/누계 조회 |
| `/api/admin/stats` | `GET` | 기본 | 필수 (`401`) | `no-store` | `kr_daily_stats`(시계열) + `kr_download_events`(TOP 20·최근 30건). `days`: `1\|7\|30\|90\|all` |
| `/api/admin/stocks` | `GET` | 기본 | 필수 (`401`) | `no-store` | `kr_get_stock_download_stats` RPC `.range()` 전량 조회(1차) → RPC 미존재(`PGRST202`/`42883`) 시 `kr_download_events` 인메모리 집계 폴백(`rpcMode: false`). `export=csv` 시 전체 행 CSV |
| `/api/admin/stocks/[ticker]` | `GET` | 기본 | 필수 (`401`) | `no-store` | `/^[0-9A-Za-z]{6}$/` 검증(`400`). `kr_download_events` `.range()` 조회로 0-fill 일별 추이, 기기 비중, 최근 20건 반환 |
| `/api/admin/downloads` | `GET` | 기본 | 필수 (`401`) | `no-store` | `ticker`(`/^[0-9A-Za-z]{6}$/`), `q`(PostgREST 필터 이스케이프), `device` 필터 페이지네이션 + 기기별 건수. `export=csv` 시 최대 5,000건 CSV |

---

## 4. 프론트엔드 주요 기능 및 설계 패턴

### 4-1. 메인 스크리너 (`src/components/ScreenerClient.tsx`)
- **테이블·필터·정렬**: `public/data/kr_screener.json`을 클라이언트에서 로드(또는 SSR `initialData`)해 50행 페이지네이션, 컬럼 너비 드래그 리사이즈(`localStorage` 키 `kr_screener_col_widths_v1`), `ColumnFilterPopover` 기반 수치 범위/범주(`market`, `sector`, `industry`) 필터 제공.
- **호버 인사이트**:
  - `CompanyHoverCell`: `kr_company_descriptions.json` 기반 기업 개요 표시
  - `MetricHoverCell` + `MetricHistoryChart`: 매출/순이익/자산/부채 10년 추이 SVG 차트
  - `DividendHoverCell`: 배당금 이력 및 배당수익률 상세
- **개인 메모/백업 (`src/lib/notes.ts`, `TickerNotePopover.tsx`)**: 종목별 상태(`관심` / `보류` / `패스`)와 메모를 `localStorage`(`kr_screener_notes_v1`)에 저장하고 JSON 내보내기/불러오기 병합 지원.
- **모바일 다운로드 후 한도 동기화**: 모바일에서 파일 다운로드 이동 후 복귀 시 `visibilitychange` 이벤트와 `pendingMobileSyncRef`를 통해 `/api/financials/quota`를 재조회한다.
- **관리자 시크릿 배지**: 마운트 시 `GET /api/admin/summary`를 호출해 `authenticated === true`인 경우에만 헤더에 오늘/누계 방문·다운로드 배지를 렌더링한다. 비인증 일반 사용자에게도 `200 { authenticated: false }`를 내려 브라우저 DevTools에 `401` 에러가 남지 않도록 설계되었다.

### 4-2. 10개년 수정주가 호버 카드 (`src/components/PriceHistoryCard.tsx`)
- **중복 요청 방지 및 캐싱**: 모듈 스코프 `priceHistoryCache` Map(세션 내 캐시)과 `inFlightPriceRequests` Promise Map(동일 종목 동시 hover 시 네트워크 요청 1회로 병합) 사용.
- **디바운스 & 뷰포트 클램핑**: `@radix-ui/react-hover-card` (`openDelay={120}`, `closeDelay={100}`)에 `sticky="always"`, `collisionPadding={16}`, `avoidCollisions={true}`, `max-w-[calc(100vw-32px)]`, `max-h-[calc(100vh-32px)]`를 적용해 화면 밖 잘림을 방지한다.
- **모바일 및 비정규 종목코드 처리**: `(hover: none), (pointer: coarse)` 미디어 쿼리로 터치 기기에서는 탭 토글로 동작하며, `/^\d{6}$/`가 아닌 영숫자 종목코드나 시세 미존재 종목은 정적 텍스트 셀로 렌더링한다.

### 4-3. 관리자 3탭 대시보드 (`/admin`)
- **URL 쿼리 동기화**: `src/app/admin/page.tsx`가 `searchParams`를 `await`해 `initialTab`(`overview` | `stocks` | `logs`)을 주입하고, `AdminDashboardClient.tsx`는 `window.history.replaceState` + `popstate` 리스너로 새로고침 및 뒤로가기를 지원한다.
- **공통 기간 필터**: 상단 `오늘(1)` / `7일(7)` / `30일(30)` / `90일(90)` / `전체(all)` 선택 상태가 3개 탭 및 상세 드로어에 공통 적용된다.
- **종목별 통계 (`AdminStocksTab.tsx`)**: 250ms 검색 디바운스, 최소 다운로드 건수 필터, 양방향 컬럼·셀렉트 정렬, TOP 10 수평 막대 차트, 기기 비중 스택 바, 직전 기간 대비 증감(`NEW` / `+N` / `-N`), `fetch`+`Blob` 방식 CSV 다운로드 제공.
- **종목 상세 드로어 (`AdminStockDetailDrawer.tsx`)**: 테이블 행 또는 TOP 10 막대 클릭 시 우측 슬라이드 패널 오픈(`Escape`/배경 클릭 닫기), 네이버 증권 링크, 일별 SVG 막대 차트, 기기 비중, 최근 20건 이벤트 표시. `로그 탭에서 보기` 클릭 시 드로어를 닫고 `logs` 탭으로 전환하면서 해당 `ticker` 필터 칩을 자동 적용한다.

---

## 5. Supabase 스키마 및 운영 주의사항

### 5-1. 공용 DB 격리 및 보안
- **격리 규칙**: 동일 Supabase 프로젝트를 쓰는 `US-screener` 객체와 충돌을 막기 위해 본 프로젝트는 모든 테이블·인덱스·RPC에 `kr_` 접두사를 사용한다.
- **RLS 및 권한**: 아래 3개 테이블 모두 `enable row level security`가 켜져 있고 `anon`/`authenticated` 정책이 없으므로, `service_role` 키를 사용하는 서버 Route Handler에서만 접근 가능하다. RPC 역시 `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`로 잠겨 있다.

### 5-2. 테이블 · 인덱스 · RPC 목록 (`supabase/kr_analytics_setup.sql`, `kr_analytics_stock_detail.sql`)
- **테이블 3종**:
  - `public.kr_daily_stats` (`stat_date` PK, `unique_visitors`, `page_views`, `downloads`, `updated_at`)
  - `public.kr_visitor_daily_uniques` (`(stat_date, visitor_hash)` PK, `first_seen_at`)
  - `public.kr_download_events` (`id` identity PK, `stat_date`, `ticker`, `corp_code`, `company_name`, `visitor_hash`, `device_type`, `created_at`)
- **인덱스 4종 (`kr_download_events`)**: `idx_kr_download_events_stat_date`, `idx_kr_download_events_created_at`, `idx_kr_download_events_ticker`, `idx_kr_download_events_stat_date_ticker (stat_date desc, ticker)`
- **RPC 3종 (`security definer`, `set search_path = public`)**:
  - `kr_record_visit(p_stat_date date, p_visitor_hash text)`
  - `kr_record_download(p_stat_date date, p_ticker text, p_corp_code text, p_company_name text, p_visitor_hash text, p_device_type text)`
  - `kr_get_stock_download_stats(p_start_date date, p_end_date date, p_prev_start_date date, p_prev_end_date date)`

### 5-3. `visitor_hash` 설계 및 `rpcMode` 폴백
- **일별 순다운로드 의미**: `computeVisitorHash`는 `sha256(firstIp|ua|statDate|salt)`로 KST 날짜마다 해시를 새로 생성한다(원본 IP 미저장). 따라서 다일간 조회 시 `daily_unique_downloaders`는 `(stat_date, visitor_hash)` 조합 중복을 제거한 **"일별 순다운로드(당일 중복 제외 합계)"**이며, `visitor_hash` 원본은 어떤 API 응답에도 노출하지 않는다.
- **`rpcMode` 폴백**: `/api/admin/stocks`는 `kr_get_stock_download_stats` 호출 시 `PGRST202`/`42883` 등 함수 미존재 오류가 나면 `kr_download_events`를 1,000행 단위로 순회해 동일 기준으로 서버 집계하고 `rpcMode: false`를 반환한다(UI 상단 안내 배너 표시).

---

## 6. 환경 변수 목록 (키는 코드 내 `process.env.*` / `os.environ` 전체 스캔 기준)

| 키 | 용도 | 필수 여부 | 적용 위치 |
|---|---|---|---|
| `DART_API_KEY` | OpenDART 공시/재무제표 API 인증키 (`RATE_LIMIT_SECRET` 미설정 시 쿠키 서명 폴백 키 겸용) | 필수 | Vercel / 로컬 `.env.local` / Python `01`, `02` 스크립트 |
| `ADMIN_SECRET` | `/admin` 로그인 비밀번호 검증 및 `kr_admin_session` 쿠키 HMAC 서명 (`RATE_LIMIT_SECRET` 미설정 시 방문자 해시 솔트 겸용) | 관리자 기능 시 필수 | Vercel / 로컬 `.env.local` |
| `SUPABASE_URL` | 공용 Supabase 프로젝트 URL | 통계 기능 시 필수 | Vercel / 로컬 `.env.local` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase `service_role` 비밀키 (RLS 우회·RPC 실행, 절대 클라이언트 노출 금지) | 통계 기능 시 필수 | Vercel / 로컬 `.env.local` |
| `RATE_LIMIT_SECRET` | 일일 다운로드 한도 쿠키/IP 해시 서명 및 `visitor_hash` 솔트 | 선택 | Vercel / 로컬 `.env.local` |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis REST 엔드포인트 (설정 시 IP 기반 글로벌 한도 모드 활성화) | 선택 | Vercel / 로컬 `.env.local` |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST 인증 토큰 | 선택 | Vercel / 로컬 `.env.local` |

---

## 7. 현재 인계 시점 상태 (Handover Snapshot)
- **기준 시각**: `2026-12-18 (KST)`
- **직전 라이브 배포 커밋 (`origin/main`)**: `410ecc4` (`feat: add detailed stock download analytics and log tabs in admin dashboard`)
- **운영 DB / 라이브 배포 확인 상태**:
  - `supabase/kr_analytics_stock_detail.sql`은 이미 운영 Supabase에 적용 완료되었으며, `kr_get_stock_download_stats` RPC 정상 응답 확인됨.
  - 라이브 사이트(`https://kr-screener-nine.vercel.app/api/admin/stocks`)에서 `rpcMode: true`, `Cache-Control: no-store`, `visitor_hash` 미노출 상태 검증 완료.
- **인계 직후 남은 작업**:
  - 본 인수인계 문서 커밋(`CLAUDE.md`, `docs/ARCHITECTURE.md`, `.env.example`)은 로컬 커밋까지만 완료된 상태이므로, 원격 반영이 필요할 때 `git pull --rebase && git push`를 실행한다.
  - 대기 중인 Supabase SQL 마이그레이션 없음.

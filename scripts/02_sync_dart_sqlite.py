"""Sync 10-11 years of OpenDART annual financial statements into SQLite.

Reads ``data/kr_master.json``, calls OpenDART ``fnlttSinglAcntAll.json`` with
3-year anchor jumping and interior gap-fill (CFS first, automatic OFS fallback),
normalizes key metrics via ``dart_normalizer.py``, and stores results in
``data/kr_financials.db`` with resumable ``sync_status`` tracking.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

import requests
from tqdm import tqdm

# Allow imports whether executed from repo root or scripts/ directory.
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from dart_normalizer import (  # noqa: E402
    FetchedReport,
    YearSlice,
    extract_year_slices_from_report,
    merge_reports_to_yearly_records,
)

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT_DIR = SCRIPT_DIR.parent
MASTER_PATH = ROOT_DIR / "data" / "kr_master.json"
DEFAULT_DB_PATH = ROOT_DIR / "data" / "kr_financials.db"

OPENDART_SINGLE_ACNT_ALL_URL = (
    "https://opendart.fss.or.kr/api/fnlttSinglAcntAll.json"
)
REPORT_CODE_ANNUAL = "11011"
MIN_DART_XBRL_YEAR = 2015
REQUEST_TIMEOUT_SECONDS = 15
RETRY_DELAYS_SECONDS = (0.5, 1.5, 3.0)
TRANSIENT_DART_STATUSES = frozenset({"800", "900"})
FATAL_AUTH_DART_STATUSES = frozenset({"010", "011", "012", "901"})


class ApiBudgetReachedError(RuntimeError):
    """Raised when --max-calls budget for this run is reached."""


class DartQuotaExceededError(RuntimeError):
    """Raised when OpenDART returns status 020 (daily limit exceeded)."""


class DartFatalAuthError(RuntimeError):
    """Raised when OpenDART rejects the API key (010/011/012/901)."""


class DartRequestError(RuntimeError):
    """Raised after transient OpenDART or network failures exhaust retries."""


def _sanitize_error_text(text: str) -> str:
    """Redact API keys from exception strings before logging or persisting."""
    return re.sub(r"crtfc_key=[^&\s'\"()]+", "crtfc_key=***", text)


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_dart_api_key(root_dir: Path) -> str:
    """Load DART_API_KEY from environment or local .env / .env.local file."""
    env_key = os.environ.get("DART_API_KEY", "").strip()
    if env_key:
        return env_key

    for filename in (".env", ".env.local"):
        env_path = root_dir / filename
        if not env_path.exists():
            continue
        for raw_line in env_path.read_text(encoding="utf-8-sig", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == "DART_API_KEY":
                cleaned = value.strip().strip('"').strip("'").strip()
                if cleaned:
                    return cleaned

    raise RuntimeError(
        "DART_API_KEY가 환경 변수나 .env / .env.local에 설정되어 있지 않습니다."
    )


class DartClient:
    """HTTP session wrapper around OpenDART fnlttSinglAcntAll with quota/budget guards."""

    def __init__(self, api_key: str, *, max_calls: int, delay: float) -> None:
        self.api_key = api_key
        self.max_calls = max_calls
        self.delay = max(0.0, delay)
        self.total_calls = 0
        self.session = requests.Session()
        self.session.headers.update(
            {
                "User-Agent": "KR-Screener/1.0",
                "Accept": "application/json",
            }
        )

    def close(self) -> None:
        self.session.close()

    def fetch_single_account_all(
        self,
        *,
        corp_code: str,
        bsns_year: int,
        fs_div: str,
    ) -> tuple[str, list[dict[str, Any]]]:
        """Fetch raw rows for one (corp_code, bsns_year, fs_div) call."""
        params = {
            "crtfc_key": self.api_key,
            "corp_code": corp_code,
            "bsns_year": str(bsns_year),
            "reprt_code": REPORT_CODE_ANNUAL,
            "fs_div": fs_div,
        }

        last_err: Exception | None = None
        for attempt in range(len(RETRY_DELAYS_SECONDS) + 1):
            if self.total_calls >= self.max_calls:
                raise ApiBudgetReachedError(
                    f"실행 최대 호출 상한({self.max_calls:,}회)에 도달했습니다."
                )

            if self.total_calls > 0 and self.delay > 0:
                time.sleep(self.delay)

            self.total_calls += 1
            try:
                resp = self.session.get(
                    OPENDART_SINGLE_ACNT_ALL_URL,
                    params=params,
                    timeout=REQUEST_TIMEOUT_SECONDS,
                )
            except requests.RequestException as exc:
                last_err = DartRequestError(_sanitize_error_text(str(exc)))
                if attempt < len(RETRY_DELAYS_SECONDS):
                    time.sleep(RETRY_DELAYS_SECONDS[attempt])
                    continue
                raise last_err from None

            if resp.status_code >= 500 or resp.status_code == 429:
                last_err = DartRequestError(f"OpenDART HTTP {resp.status_code}")
                if attempt < len(RETRY_DELAYS_SECONDS):
                    time.sleep(RETRY_DELAYS_SECONDS[attempt])
                    continue
                raise last_err

            if not resp.ok:
                raise DartRequestError(f"OpenDART HTTP {resp.status_code}")

            try:
                payload = resp.json()
            except ValueError:
                snippet = resp.text.strip()[:120]
                last_err = DartRequestError(f"OpenDART 비정상 JSON 응답: {snippet}")
                if attempt < len(RETRY_DELAYS_SECONDS):
                    time.sleep(RETRY_DELAYS_SECONDS[attempt])
                    continue
                raise last_err from None

            status = str(payload.get("status") or "900").strip()
            message = str(payload.get("message") or "").strip()

            if status == "000":
                rows = payload.get("list")
                return "000", rows if isinstance(rows, list) else []

            if status == "013":
                return "013", []

            if status == "020":
                raise DartQuotaExceededError(
                    f"OpenDART 일일 요청 한도 초과 [020]: {message}"
                )

            if status in FATAL_AUTH_DART_STATUSES:
                raise DartFatalAuthError(f"OpenDART 인증 오류 [{status}]: {message}")

            if status in TRANSIENT_DART_STATUSES:
                last_err = DartRequestError(f"OpenDART 일시 오류 [{status}]: {message}")
                if attempt < len(RETRY_DELAYS_SECONDS):
                    time.sleep(RETRY_DELAYS_SECONDS[attempt])
                    continue
                raise last_err

            raise DartRequestError(f"OpenDART 오류 [{status}]: {message}")

        raise last_err or DartRequestError("OpenDART 요청 실패")


def init_db(db_path: Path) -> sqlite3.Connection:
    """Create SQLite tables and indexes if they do not exist."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")

    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS financials (
            corp_code TEXT NOT NULL,
            stock_code TEXT NOT NULL,
            year INTEGER NOT NULL,
            fs_div TEXT NOT NULL,
            is_source TEXT,
            source_bsns_year INTEGER NOT NULL,
            revenue INTEGER,
            operating_income INTEGER,
            net_income INTEGER,
            net_income_controlling INTEGER,
            eps INTEGER,
            operating_cash_flow INTEGER,
            investing_cash_flow INTEGER,
            capex INTEGER,
            total_assets INTEGER,
            total_liabilities INTEGER,
            total_equity INTEGER,
            controlling_equity INTEGER,
            dividends_paid INTEGER,
            is_balanced INTEGER,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (corp_code, year)
        );

        CREATE INDEX IF NOT EXISTS idx_financials_stock_year
            ON financials(stock_code, year);

        CREATE TABLE IF NOT EXISTS sync_status (
            corp_code TEXT PRIMARY KEY,
            stock_code TEXT NOT NULL,
            status TEXT NOT NULL,
            years_count INTEGER NOT NULL DEFAULT 0,
            latest_year INTEGER,
            api_calls INTEGER NOT NULL DEFAULT 0,
            error_message TEXT,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.commit()
    return conn


UPSERT_FINANCIAL_SQL = """
INSERT INTO financials (
    corp_code, stock_code, year, fs_div, is_source, source_bsns_year,
    revenue, operating_income, net_income, net_income_controlling, eps,
    operating_cash_flow, investing_cash_flow, capex,
    total_assets, total_liabilities, total_equity, controlling_equity,
    dividends_paid, is_balanced, updated_at
) VALUES (
    :corp_code, :stock_code, :year, :fs_div, :is_source, :source_bsns_year,
    :revenue, :operating_income, :net_income, :net_income_controlling, :eps,
    :operating_cash_flow, :investing_cash_flow, :capex,
    :total_assets, :total_liabilities, :total_equity, :controlling_equity,
    :dividends_paid, :is_balanced, :updated_at
)
ON CONFLICT(corp_code, year) DO UPDATE SET
    stock_code = excluded.stock_code,
    fs_div = excluded.fs_div,
    is_source = excluded.is_source,
    source_bsns_year = excluded.source_bsns_year,
    revenue = excluded.revenue,
    operating_income = excluded.operating_income,
    net_income = excluded.net_income,
    net_income_controlling = excluded.net_income_controlling,
    eps = excluded.eps,
    operating_cash_flow = excluded.operating_cash_flow,
    investing_cash_flow = excluded.investing_cash_flow,
    capex = excluded.capex,
    total_assets = excluded.total_assets,
    total_liabilities = excluded.total_liabilities,
    total_equity = excluded.total_equity,
    controlling_equity = excluded.controlling_equity,
    dividends_paid = excluded.dividends_paid,
    is_balanced = excluded.is_balanced,
    updated_at = excluded.updated_at
WHERE excluded.source_bsns_year >= financials.source_bsns_year;
"""

UPSERT_STATUS_SQL = """
INSERT INTO sync_status (
    corp_code, stock_code, status, years_count, latest_year,
    api_calls, error_message, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(corp_code) DO UPDATE SET
    stock_code = excluded.stock_code,
    status = excluded.status,
    years_count = excluded.years_count,
    latest_year = excluded.latest_year,
    api_calls = excluded.api_calls,
    error_message = excluded.error_message,
    updated_at = excluded.updated_at;
"""


def _save_records(
    conn: sqlite3.Connection,
    *,
    corp_code: str,
    stock_code: str,
    records: list[dict[str, Any]],
    now_iso: str,
) -> None:
    if not records:
        return
    rows = [
        {
            "corp_code": corp_code,
            "stock_code": stock_code,
            "updated_at": now_iso,
            **rec,
        }
        for rec in records
    ]
    conn.executemany(UPSERT_FINANCIAL_SQL, rows)


def _save_status(
    conn: sqlite3.Connection,
    *,
    corp_code: str,
    stock_code: str,
    status: str,
    years_count: int,
    latest_year: int | None,
    api_calls: int,
    error_message: str | None,
    now_iso: str,
) -> None:
    conn.execute(
        UPSERT_STATUS_SQL,
        (
            corp_code,
            stock_code,
            status,
            years_count,
            latest_year,
            api_calls,
            error_message,
            now_iso,
        ),
    )


def _fetch_year_report_cfs_first(
    client: DartClient,
    corp_code: str,
    bsns_year: int,
) -> tuple[FetchedReport | None, dict[int, YearSlice]]:
    """Try CFS first; immediately fall back to OFS if CFS returns 013 or no rows."""
    if bsns_year < MIN_DART_XBRL_YEAR:
        return None, {}

    for fs_div in ("CFS", "OFS"):
        status, rows = client.fetch_single_account_all(
            corp_code=corp_code,
            bsns_year=bsns_year,
            fs_div=fs_div,
        )
        if status == "000" and rows:
            slices = extract_year_slices_from_report(bsns_year, fs_div, rows)
            if any(sl.has_any for sl in slices.values()):
                return FetchedReport(report_year=bsns_year, fs_div=fs_div, rows=rows), slices

    return None, {}


def _merge_coverage(
    coverage: dict[int, list[bool]],
    slices: dict[int, YearSlice],
) -> None:
    for yr, sl in slices.items():
        cov = coverage.setdefault(yr, [False, False, False])
        if sl.has_bs:
            cov[0] = True
        if sl.has_is:
            cov[1] = True
        if sl.has_cf:
            cov[2] = True


def _has_prior_comparatives(
    slices: dict[int, YearSlice],
    report_year: int,
) -> bool:
    return any(
        slices.get(y) is not None and slices[y].has_any
        for y in (report_year - 1, report_year - 2)
    )


def sync_company(
    conn: sqlite3.Connection,
    client: DartClient,
    company: dict[str, Any],
) -> tuple[str, int]:
    """Fetch, normalize, and store up to 11 years of financials for one company."""
    corp_code = company["corp_code"]
    stock_code = company["stock_code"]
    is_financial = bool(company.get("is_financial"))
    calls_before = client.total_calls

    current_year = datetime.datetime.now().year
    latest_candidates = (current_year - 1, current_year - 2)

    reports: list[FetchedReport] = []
    coverage: dict[int, list[bool]] = {}
    fetched_report_years: set[int] = set()
    latest_year: int | None = None
    latest_slices: dict[int, YearSlice] = {}

    def persist_partial(status_code: str, err_msg: str | None) -> tuple[str, int]:
        now_iso = _utc_now_iso()
        calls_used = client.total_calls - calls_before
        years_count = 0
        if reports and latest_year is not None:
            min_yr = max(MIN_DART_XBRL_YEAR, latest_year - 10)
            records = merge_reports_to_yearly_records(
                reports,
                min_year=min_yr,
                max_year=latest_year,
                is_financial=is_financial,
            )
            _save_records(
                conn,
                corp_code=corp_code,
                stock_code=stock_code,
                records=records,
                now_iso=now_iso,
            )
            years_count = len(records)
        _save_status(
            conn,
            corp_code=corp_code,
            stock_code=stock_code,
            status=status_code,
            years_count=years_count,
            latest_year=latest_year,
            api_calls=calls_used,
            error_message=err_msg,
            now_iso=now_iso,
        )
        conn.commit()
        return status_code, years_count

    try:
        # 1. Detect latest available annual report year (2025 -> fallback 2024).
        for cand_year in latest_candidates:
            fetched_report_years.add(cand_year)
            rep, slices = _fetch_year_report_cfs_first(client, corp_code, cand_year)
            if rep is not None:
                latest_year = cand_year
                latest_slices = slices
                reports.append(rep)
                _merge_coverage(coverage, slices)
                break

        if latest_year is None:
            return persist_partial(
                "NO_DATA", "최근 2개년 기준 사업보고서 재무제표 없음"
            )

        min_target_year = max(MIN_DART_XBRL_YEAR, latest_year - 10)

        # 2. Backward 3-year anchor jumping (skips if latest report lacks prior comparatives).
        if _has_prior_comparatives(latest_slices, latest_year):
            anchors = [
                y
                for y in (latest_year - 3, latest_year - 6, latest_year - 9)
                if y >= min_target_year
            ]
            for anchor in anchors:
                if anchor in fetched_report_years:
                    continue
                fetched_report_years.add(anchor)
                rep, slices = _fetch_year_report_cfs_first(client, corp_code, anchor)
                if rep is not None:
                    reports.append(rep)
                    _merge_coverage(coverage, slices)
                    if not _has_prior_comparatives(slices, anchor):
                        break
                else:
                    # Rescue boundary years (e.g., 2023 report often holds 2022/2021 comparatives
                    # for financial firms whose XBRL filings start in FY2023).
                    rescue_year = anchor + 1
                    if (
                        rescue_year < latest_year
                        and rescue_year not in fetched_report_years
                    ):
                        fetched_report_years.add(rescue_year)
                        r_rep, r_slices = _fetch_year_report_cfs_first(
                            client, corp_code, rescue_year
                        )
                        if r_rep is not None:
                            reports.append(r_rep)
                            _merge_coverage(coverage, r_slices)
                    break

        # 3. Interior gap-fill only for covered range where any statement is completely missing.
        covered_years = [
            y
            for y, cov in coverage.items()
            if min_target_year <= y <= latest_year and any(cov)
        ]
        if covered_years:
            earliest_covered = min(covered_years)
            for y in range(latest_year - 1, earliest_covered - 1, -1):
                if y in fetched_report_years:
                    continue
                cov = coverage.get(y, [False, False, False])
                if not all(cov):
                    fetched_report_years.add(y)
                    g_rep, g_slices = _fetch_year_report_cfs_first(
                        client, corp_code, y
                    )
                    if g_rep is not None:
                        reports.append(g_rep)
                        _merge_coverage(coverage, g_slices)

        return persist_partial("DONE", None)

    except (ApiBudgetReachedError, DartQuotaExceededError) as exc:
        persist_partial("PARTIAL", str(exc))
        raise
    except DartFatalAuthError:
        raise
    except DartRequestError as exc:
        return persist_partial("ERROR", str(exc))


def load_master_companies(master_path: Path) -> list[dict[str, Any]]:
    """Load companies list from data/kr_master.json."""
    if not master_path.exists():
        raise FileNotFoundError(
            f"마스터 테이블이 없습니다: {master_path} (먼저 01_build_master.py를 실행하세요)"
        )
    payload = json.loads(master_path.read_text(encoding="utf-8"))
    companies = payload.get("companies")
    if not isinstance(companies, list):
        raise RuntimeError(f"kr_master.json 형식이 올바르지 않습니다: {master_path}")
    return companies


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync OpenDART 10-11 year annual financials into SQLite."
    )
    parser.add_argument(
        "--tickers",
        type=str,
        default="",
        help="Comma-separated 6-char stock codes to sync (e.g. 005930,000660).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Process at most N pending companies (0 = no limit).",
    )
    parser.add_argument(
        "--max-calls",
        type=int,
        default=15000,
        help="Stop safely after this many OpenDART API calls (default: 15000).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-sync even if sync_status is already DONE.",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.1,
        help="Delay in seconds between OpenDART API calls (default: 0.1).",
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_DB_PATH,
        help=f"SQLite output path (default: {DEFAULT_DB_PATH}).",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    companies = load_master_companies(MASTER_PATH)
    by_stock_code = {c["stock_code"].upper(): c for c in companies}

    if args.tickers.strip():
        requested = [t.strip().upper().zfill(6) for t in args.tickers.split(",") if t.strip()]
        targets: list[dict[str, Any]] = []
        missing: list[str] = []
        for code in requested:
            comp = by_stock_code.get(code)
            if comp is None:
                missing.append(code)
            else:
                targets.append(comp)
        if missing:
            print(f"[WARN] kr_master.json에서 찾을 수 없는 종목코드: {missing}")
    else:
        targets = companies

    conn = init_db(args.db)
    done_corps: set[str] = set()
    if not args.force:
        rows = conn.execute(
            "SELECT corp_code FROM sync_status WHERE status = 'DONE'"
        ).fetchall()
        done_corps = {r["corp_code"] for r in rows}

    pending = [c for c in targets if args.force or c["corp_code"] not in done_corps]
    skipped_count = len(targets) - len(pending)

    if args.limit > 0:
        pending = pending[: args.limit]

    print(
        f"수집 대상: 전체 {len(targets):,}개 중 "
        f"완료 스킵 {skipped_count:,}개, 실행 대상 {len(pending):,}개 "
        f"(max-calls={args.max_calls:,}, force={args.force})"
    )

    if not pending:
        print("모든 대상 종목이 이미 완료(DONE) 상태입니다. API 호출 0회로 종료합니다.")
        conn.close()
        return

    api_key = load_dart_api_key(ROOT_DIR)
    client = DartClient(api_key, max_calls=args.max_calls, delay=args.delay)

    status_counts: dict[str, int] = {}
    stopped_reason: str | None = None

    try:
        progress = tqdm(pending, desc="OpenDART 수집", unit="종목")
        for company in progress:
            progress.set_postfix_str(
                f"{company['stock_code']} {company['corp_name']} | calls={client.total_calls}"
            )
            st, _ = sync_company(conn, client, company)
            status_counts[st] = status_counts.get(st, 0) + 1
    except (ApiBudgetReachedError, DartQuotaExceededError) as exc:
        stopped_reason = str(exc)
        status_counts["PARTIAL"] = status_counts.get("PARTIAL", 0) + 1
        print(f"\n[STOP] 안전 종료: {stopped_reason}")
    except DartFatalAuthError as exc:
        stopped_reason = str(exc)
        print(f"\n[ERROR] 치명적 인증 오류: {stopped_reason}", file=sys.stderr)
        sys.exit(1)
    finally:
        client.close()
        conn.close()

    print("\n" + "=" * 60)
    print("OpenDART SQLite 수집 요약")
    print("=" * 60)
    print(f"- 실행 처리 종목 수 : {sum(status_counts.values()):,}개 (스킵 {skipped_count:,}개)")
    print(f"- 상태별 분포       : {status_counts}")
    print(f"- 총 API 호출 횟수  : {client.total_calls:,}회")
    if stopped_reason:
        print(f"- 중단 사유         : {stopped_reason}")
    print(f"- SQLite DB 경로    : {args.db}")
    print("=" * 60)


if __name__ == "__main__":
    main()

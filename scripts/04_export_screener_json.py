"""Export merged KR screener JSON compatible with US-screener frontend schema.

Combines ``data/kr_master.json``, ``data/kr_market_latest.json``, and
``data/kr_financials.db`` into ``public/data/kr_screener.json``.

Unit convention:
- All monetary values (``marketCap``, ``price``, ``latestRevenue``, ``*History``,
  etc.) are integer KRW (원 단위 정수, ``amountUnit: "KRW"``).
- Valuation & ratio fields: ``per`` (배, 1 decimal), ``pbr`` (배, 2 decimals),
  ``roe`` (%, 2 decimals), ``dividendYield`` (%, 2 decimals),
  ``operatingMargin`` (%, 2 decimals), ``netMargin`` (%, 2 decimals),
  ``revenueGrowthYoY`` (%, 2 decimals).
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Sequence

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_MASTER_PATH = ROOT_DIR / "data" / "kr_master.json"
DEFAULT_MARKET_PATH = ROOT_DIR / "data" / "kr_market_latest.json"
DEFAULT_DB_PATH = ROOT_DIR / "data" / "kr_financials.db"
DEFAULT_OUTPUT_PATH = ROOT_DIR / "public" / "data" / "kr_screener.json"

MAX_VALID_DIVIDEND_YIELD_PCT = 50.0

SECTOR_KEYWORD_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "반도체·전자",
        (
            "반도체",
            "전자부품",
            "통신 및 방송 장비",
            "영상 및 음향",
            "컴퓨터 및 주변장치",
            "전기장비",
            "전동기",
            "전지",
            "가전",
            "전자관",
            "광학",
        ),
    ),
    (
        "IT·소프트웨어",
        ("소프트웨어", "컴퓨터 프로그래밍", "정보서비스", "자료처리", "포털", "정보통신"),
    ),
    (
        "제약·바이오",
        ("의약품", "의료용", "의료용품", "자연과학 및 공학 연구개발", "바이오"),
    ),
    (
        "화학·소재",
        ("화학", "플라스틱", "고무", "석유 정제", "시멘트", "유리", "펄프", "종이"),
    ),
    (
        "기계·운송장비",
        ("자동차", "선박", "항공", "철도", "기계", "장비 제조", "엔진"),
    ),
    ("철강·금속", ("철강", "비철금속", "금속")),
    ("건설·부동산", ("건설", "토목", "건축", "부동산")),
    (
        "식품·음료",
        ("음식료", "식품", "식료품", "음료", "도축", "곡물", "과실", "사료", "담배"),
    ),
    (
        "유통·소비재",
        (
            "도매",
            "소매",
            "백화점",
            "무역",
            "운송",
            "창고",
            "숙박",
            "음식점",
            "교육",
            "섬유",
            "의복",
            "직물",
            "가구",
            "가죽",
            "신발",
        ),
    ),
    ("미디어·콘텐츠", ("방송", "영화", "오디오", "출판", "창작", "게임", "광고", "오락")),
    ("통신·유틸리티", ("통신업", "전기", "가스", "증기", "수도", "폐기물")),
)


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def map_ksic_to_sector(
    industry: str,
    *,
    is_financial: bool,
) -> str:
    """Map Korean KSIC industry text into broad screener sector buckets."""
    if is_financial:
        return "금융"
    ind = industry.strip()
    if not ind:
        return "지주·기타"
    for sector_name, keywords in SECTOR_KEYWORD_RULES:
        if any(kw in ind for kw in keywords):
            return sector_name
    return "지주·기타"


def _build_history(
    rows_asc: Sequence[dict[str, Any]],
    column: str,
    history_years: int,
) -> list[dict[str, Any]]:
    points = [
        {"year": str(row["year"]), "value": int(row[column])}
        for row in rows_asc
        if row.get(column) is not None
    ]
    if history_years > 0 and len(points) > history_years:
        return points[-history_years:]
    return points


def _safe_pct(numerator: int | None, denominator: int | None) -> float | None:
    if numerator is None or denominator is None or denominator <= 0:
        return None
    return round((float(numerator) / float(denominator)) * 100.0, 2)


def _atomic_write_json(path: Path, payload: dict[str, Any], *, pretty: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        if pretty:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
        else:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, path)


def build_stock_item(
    company: dict[str, Any],
    quote: dict[str, Any] | None,
    rows_asc: Sequence[dict[str, Any]],
    *,
    history_years: int,
) -> dict[str, Any]:
    """Build one StockItem compatible with US-screener schema plus KR fields."""
    stock_code = company["stock_code"]
    industry = str(company.get("industry") or "").strip()
    is_financial = bool(company.get("is_financial"))
    sector = map_ksic_to_sector(industry, is_financial=is_financial)

    market_cap = int(quote["market_cap"]) if quote and quote.get("market_cap") else 0
    price = int(quote["price"]) if quote and quote.get("price") else None
    valid_mcap = market_cap > 0

    latest = rows_asc[-1] if rows_asc else None
    latest_year = int(latest["year"]) if latest else None
    fs_type = str(latest["fs_div"]) if latest else None

    latest_rev = latest.get("revenue") if latest else None
    latest_op = latest.get("operating_income") if latest else None
    latest_ni = latest.get("net_income") if latest else None
    latest_ni_ctrl = latest.get("net_income_controlling") if latest else None
    latest_assets = latest.get("total_assets") if latest else None
    latest_liab = latest.get("total_liabilities") if latest else None
    latest_eq = latest.get("total_equity") if latest else None
    latest_eq_ctrl = latest.get("controlling_equity") if latest else None
    latest_div = latest.get("dividends_paid") if latest else None
    is_balanced = (
        bool(latest["is_balanced"])
        if latest and latest.get("is_balanced") is not None
        else None
    )

    # Controlling-interest fallback for valuations while preserving raw DB NULLs.
    effective_ni = latest_ni_ctrl if latest_ni_ctrl is not None else latest_ni
    effective_eq = latest_eq_ctrl if latest_eq_ctrl is not None else latest_eq

    per: float | None = None
    if valid_mcap and effective_ni is not None and effective_ni > 0:
        raw_per = float(market_cap) / float(effective_ni)
        if raw_per >= 0.1:
            per = round(raw_per, 1)

    pbr: float | None = None
    if valid_mcap and effective_eq is not None and effective_eq > 0:
        raw_pbr = float(market_cap) / float(effective_eq)
        if raw_pbr >= 0.01:
            pbr = round(raw_pbr, 2)

    roe = _safe_pct(effective_ni, effective_eq)
    operating_margin = _safe_pct(latest_op, latest_rev)
    net_margin = _safe_pct(effective_ni, latest_rev)

    dividend_yield: float | None = None
    if valid_mcap and latest_div is not None and latest_div > 0:
        raw_yield = (float(latest_div) / float(market_cap)) * 100.0
        if raw_yield <= MAX_VALID_DIVIDEND_YIELD_PCT:
            dividend_yield = round(raw_yield, 2)

    revenue_growth_yoy: float | None = None
    if latest_year is not None and latest_rev is not None:
        prev_row = next(
            (r for r in rows_asc if r["year"] == latest_year - 1), None
        )
        prev_rev = prev_row.get("revenue") if prev_row else None
        if prev_rev is not None and prev_rev > 0:
            revenue_growth_yoy = round(
                ((float(latest_rev) - float(prev_rev)) / float(prev_rev)) * 100.0, 2
            )

    return {
        "rank": 0,  # Populated after sorting descending by marketCap.
        "ticker": stock_code,
        "corpCode": company["corp_code"],
        "company": company["corp_name"],
        "market": company["market"],
        "fsType": fs_type,
        "isFinancial": is_financial,
        "financialCategory": company.get("financial_category"),
        "marketCap": market_cap,
        "price": price,
        "per": per,
        "pbr": pbr,
        "roe": roe,
        "dividendYield": dividend_yield,
        "operatingMargin": operating_margin,
        "netMargin": net_margin,
        "revenueGrowthYoY": revenue_growth_yoy,
        "sector": sector,
        "industry": industry or "-",
        "latestYear": latest_year,
        "latestRevenue": latest_rev,
        "revenueHistory": _build_history(rows_asc, "revenue", history_years),
        "latestNetIncome": latest_ni,
        "netIncomeHistory": _build_history(rows_asc, "net_income", history_years),
        "latestNetIncomeControlling": latest_ni_ctrl,
        "latestTotalAssets": latest_assets,
        "assetsHistory": _build_history(rows_asc, "total_assets", history_years),
        "latestTotalLiabilities": latest_liab,
        "liabilitiesHistory": _build_history(
            rows_asc, "total_liabilities", history_years
        ),
        "latestTotalEquity": latest_eq,
        "latestControllingEquity": latest_eq_ctrl,
        "latestDividendsPaid": latest_div,
        "dividendsHistory": _build_history(rows_asc, "dividends_paid", history_years),
        "isBalanced": is_balanced,
    }


def load_financials_by_corp(db_path: Path) -> dict[str, list[dict[str, Any]]]:
    """Read all annual rows grouped by corp_code in ascending year order."""
    if not db_path.exists():
        raise FileNotFoundError(f"SQLite DB 파일이 없습니다: {db_path}")

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT * FROM financials ORDER BY corp_code ASC, year ASC"
        ).fetchall()
    finally:
        conn.close()

    by_corp: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_corp[row["corp_code"]].append(dict(row))
    return by_corp


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Export KR screener static JSON from SQLite, master, and market quotes."
    )
    parser.add_argument("--master", type=Path, default=DEFAULT_MASTER_PATH)
    parser.add_argument("--market", type=Path, default=DEFAULT_MARKET_PATH)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT_PATH)
    parser.add_argument(
        "--history-years",
        type=int,
        default=10,
        help="Maximum annual history points per metric (default: 10).",
    )
    parser.add_argument(
        "--include-no-financials",
        action="store_true",
        help="Include companies that have no rows in SQLite financials yet.",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Write indented JSON instead of compact production JSON.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    if not args.master.exists():
        print(f"[ERROR] 마스터 파일이 없습니다: {args.master}", file=sys.stderr)
        return 1
    if not args.market.exists():
        print(f"[ERROR] 시세 파일이 없습니다: {args.market}", file=sys.stderr)
        return 1

    master = json.loads(args.master.read_text(encoding="utf-8"))
    market = json.loads(args.market.read_text(encoding="utf-8"))
    companies = master.get("companies") or []
    quotes = market.get("quotes") or {}
    financials_by_corp = load_financials_by_corp(args.db)

    stocks: list[dict[str, Any]] = []
    missing_quote_count = 0

    for comp in companies:
        rows_asc = financials_by_corp.get(comp["corp_code"], [])
        if not rows_asc and not args.include_no_financials:
            continue
        quote = quotes.get(comp["stock_code"])
        if quote is None:
            missing_quote_count += 1
        stocks.append(
            build_stock_item(
                comp,
                quote,
                rows_asc,
                history_years=args.history_years,
            )
        )

    stocks.sort(key=lambda s: (-s["marketCap"], s["ticker"]))
    for rank, item in enumerate(stocks, start=1):
        item["rank"] = rank

    payload = {
        "updatedAt": _utc_now_iso(),
        "tradeDate": market.get("tradeDate"),
        "currency": "KRW",
        "amountUnit": "KRW",
        "fxUpdatedAt": None,
        "fxRates": {"KRW": 1.0},
        "totalCount": len(stocks),
        "stocks": stocks,
    }
    _atomic_write_json(args.output, payload, pretty=args.pretty)

    size_kb = args.output.stat().st_size / 1024
    print("\n" + "=" * 60)
    print("KR 스크리너 정적 JSON 내보내기 완료")
    print("=" * 60)
    print(f"- 출력 파일        : {args.output} ({size_kb:,.1f} KB)")
    print(f"- 내보낸 종목 수   : {len(stocks):,}개 (기준 거래일: {payload['tradeDate']})")
    print(f"- 시세 미매핑 종목 : {missing_quote_count:,}개")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

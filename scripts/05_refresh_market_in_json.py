"""Refresh daily KR market prices, market caps, and ratios inside kr_screener.json.

Designed to run standalone (e.g., inside GitHub Actions on a runner without
``data/kr_financials.db``, ``data/kr_master.json``, or ``DART_API_KEY``).
Updates ``price`` and ``marketCap``, recalculates ``per``,
``pbr``, ``dividendYield``, and ``rank``, and refreshes top-level ``tradeDate``
and ``updatedAt`` in ``public/data/kr_screener.json``.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from collections import Counter
from pathlib import Path
from typing import Any

import requests

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent
DEFAULT_JSON_PATH = ROOT_DIR / "public" / "data" / "kr_screener.json"
MARKET_UPDATER_PATH = SCRIPT_DIR / "03_update_market_data.py"

MAX_VALID_DIVIDEND_YIELD_PCT = 50.0


def _load_market_updater_module() -> Any:
    spec = importlib.util.spec_from_file_location(
        "kr_market_updater", MARKET_UPDATER_PATH
    )
    if spec is None or spec.loader is None:
        raise RuntimeError(
            f"시세 수집 모듈을 불러올 수 없습니다: {MARKET_UPDATER_PATH}"
        )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _recalculate_valuations(stock: dict[str, Any]) -> None:
    market_cap = int(stock.get("marketCap") or 0)
    valid_mcap = market_cap > 0

    ni_ctrl = stock.get("latestNetIncomeControlling")
    ni_total = stock.get("latestNetIncome")
    effective_ni = ni_ctrl if ni_ctrl is not None else ni_total

    eq_ctrl = stock.get("latestControllingEquity")
    eq_total = stock.get("latestTotalEquity")
    effective_eq = eq_ctrl if eq_ctrl is not None else eq_total

    latest_div = stock.get("latestDividendsPaid")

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

    dividend_yield: float | None = None
    if valid_mcap and latest_div is not None and latest_div > 0:
        raw_yield = (float(latest_div) / float(market_cap)) * 100.0
        if raw_yield <= MAX_VALID_DIVIDEND_YIELD_PCT:
            dividend_yield = round(raw_yield, 2)

    stock["per"] = per
    stock["pbr"] = pbr
    stock["dividendYield"] = dividend_yield


def _atomic_write_json(path: Path, payload: dict[str, Any], *, pretty: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        if pretty:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
        else:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Refresh daily market data in-place inside public/data/kr_screener.json."
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_JSON_PATH,
        help=f"Input screener JSON path (default: {DEFAULT_JSON_PATH}).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output screener JSON path (default: overwrite --input in-place).",
    )
    parser.add_argument(
        "--provider",
        choices=("auto", "naver", "daum"),
        default="auto",
        help="Market data provider strategy (default: auto).",
    )
    parser.add_argument(
        "--min-match-ratio",
        type=float,
        default=0.80,
        help="Minimum matched ticker ratio required before overwriting (default: 0.80).",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Write indented JSON instead of compact production JSON.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    input_path: Path = args.input
    output_path: Path = args.output or input_path

    if not input_path.exists():
        print(f"[ERROR] 스크리너 JSON 파일이 없습니다: {input_path}", file=sys.stderr)
        return 1

    try:
        payload = json.loads(input_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[ERROR] 스크리너 JSON 파싱 실패: {exc}", file=sys.stderr)
        return 1

    stocks = payload.get("stocks")
    if not isinstance(stocks, list) or not stocks:
        print("[ERROR] stocks 배열이 비어 있거나 올바르지 않습니다.", file=sys.stderr)
        return 1

    targets_by_code: dict[str, dict[str, Any]] = {}
    for stock in stocks:
        if not isinstance(stock, dict):
            continue
        code = str(stock.get("ticker") or "").strip().upper()
        if not code:
            continue
        targets_by_code[code] = {
            "corp_name": str(stock.get("company") or ""),
            "market": str(stock.get("market") or ""),
        }

    if not targets_by_code:
        print("[ERROR] 유효한 ticker 항목이 없습니다.", file=sys.stderr)
        return 1

    updater = _load_market_updater_module()
    min_ratio = float(args.min_match_ratio)
    key_anchors = tuple(updater.KEY_ANCHOR_CODES)

    session = requests.Session()
    session.headers.update(updater.BASE_HEADERS)
    quotes: dict[str, dict[str, Any]] = {}
    primary_provider = args.provider

    try:
        if args.provider in ("auto", "naver"):
            print("1/3 Naver Mobile 일괄 시세 수집 중 (KOSPI/KOSDAQ)...")
            try:
                quotes = updater.fetch_naver_bulk(session, targets_by_code)
                primary_provider = "naver_mobile"
            except Exception as exc:  # noqa: BLE001
                print(f"[WARN] Naver 일괄 수집 실패: {exc}")
                if args.provider == "naver":
                    return 1

        min_bulk_ok = int(len(targets_by_code) * min_ratio)
        if args.provider == "daum" or (
            args.provider == "auto" and len(quotes) < min_bulk_ok
        ):
            print("1b/3 Daum Finance 일괄 시세 폴백 수집 중...")
            try:
                daum_quotes = updater.fetch_daum_bulk(session, targets_by_code)
                for code, rec in daum_quotes.items():
                    quotes.setdefault(code, rec)
                if not quotes or len(daum_quotes) > len(quotes) / 2:
                    primary_provider = "daum_bulk"
            except Exception as exc:  # noqa: BLE001
                print(f"[WARN] Daum 일괄 수집 실패: {exc}")
                if args.provider == "daum":
                    return 1

        missing_codes = [c for c in targets_by_code if c not in quotes]
        if missing_codes and len(missing_codes) <= 100:
            print(f"2/3 누락 종목 {len(missing_codes)}개 개별 시세 보완 중...")
            for code in missing_codes:
                rec = updater.fetch_single_quote(
                    session, code, targets_by_code[code]
                )
                if rec is not None:
                    quotes[code] = rec
    finally:
        session.close()

    # Safety guards BEFORE touching target JSON.
    min_required = int(len(targets_by_code) * min_ratio)
    present_anchors = [c for c in key_anchors if c in targets_by_code]
    missing_anchors = [c for c in present_anchors if c not in quotes]
    if len(quotes) < min_required or missing_anchors:
        print(
            f"[ERROR] 안전 임계치 미달로 기존 JSON 보존: "
            f"매핑 {len(quotes):,}/{len(targets_by_code):,} (최소 {min_required:,}), "
            f"누락 앵커={missing_anchors}",
            file=sys.stderr,
        )
        return 1

    updated_count = 0
    preserved_count = 0
    for stock in stocks:
        code = str(stock.get("ticker") or "").strip().upper()
        quote = quotes.get(code)
        if quote is not None:
            stock["price"] = int(quote["price"])
            stock["marketCap"] = int(quote["market_cap"])
            updated_count += 1
        else:
            preserved_count += 1
        _recalculate_valuations(stock)

    stocks.sort(
        key=lambda s: (-(int(s.get("marketCap") or 0)), str(s.get("ticker") or ""))
    )
    for rank, item in enumerate(stocks, start=1):
        item["rank"] = rank

    date_counts = Counter(
        q["trade_date"] for q in quotes.values() if q.get("trade_date")
    )
    trade_date = (
        date_counts.most_common(1)[0][0]
        if date_counts
        else payload.get("tradeDate")
    )

    payload["tradeDate"] = trade_date
    payload["updatedAt"] = updater._utc_now_iso()
    payload["totalCount"] = len(stocks)

    _atomic_write_json(output_path, payload, pretty=args.pretty)

    match_rate = (len(quotes) / len(targets_by_code) * 100.0) if targets_by_code else 0.0
    alpha_targets = [c for c in targets_by_code if not c.isdigit()]
    alpha_matched = [c for c in alpha_targets if c in quotes]
    size_kb = output_path.stat().st_size / 1024

    print("\n" + "=" * 60)
    print("KR 스크리너 JSON 시세 인플레이스 갱신 완료")
    print("=" * 60)
    print(f"- 수집 소스       : {primary_provider}")
    print(f"- 기준 거래일     : {trade_date}")
    print(
        f"- 시세 매핑률     : {len(quotes):,} / {len(targets_by_code):,} "
        f"({match_rate:.2f}%)"
    )
    print(f"- 갱신 / 유지     : 갱신 {updated_count:,}개 / 기존 유지 {preserved_count:,}개")
    print(f"- 영숫자 종목코드 : {len(alpha_matched):,} / {len(alpha_targets):,} 매핑")
    print(f"- 저장 경로       : {output_path} ({size_kb:,.1f} KB)")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

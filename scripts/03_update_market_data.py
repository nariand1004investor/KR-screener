"""Fetch latest daily KR stock price, market cap, and listed shares.

Reads ``data/kr_master.json`` and stores quotes in ``data/kr_market_latest.json``.
Designed for GitHub Actions (overseas IP) reliability: uses Naver Mobile stock
list API as primary bulk source, Daum Finance market-cap API as automatic bulk
fallback, and single-quote endpoints for gap-filling or ``--tickers`` runs.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

import requests

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT_DIR = Path(__file__).resolve().parent.parent
MASTER_PATH = ROOT_DIR / "data" / "kr_master.json"
DEFAULT_OUTPUT_PATH = ROOT_DIR / "data" / "kr_market_latest.json"

NAVER_BULK_URL = (
    "https://m.stock.naver.com/api/stocks/marketValue/{market}"
    "?page={page}&pageSize={page_size}"
)
NAVER_BASIC_URL = "https://m.stock.naver.com/api/stock/{code}/basic"
NAVER_INTEG_URL = "https://m.stock.naver.com/api/stock/{code}/integration"

DAUM_BULK_URL = (
    "https://finance.daum.net/api/trend/market_capitalization"
    "?page={page}&perPage={page_size}&fieldName=marketCap&order=desc"
    "&market={market}&pagination=true"
)
DAUM_SINGLE_URL = "https://finance.daum.net/api/quotes/A{code}"

BASE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
}

REQUEST_TIMEOUT_SECONDS = 20
RETRY_DELAYS_SECONDS = (1.0, 2.0, 4.0)
PAGE_SIZE = 100
PAGE_DELAY_SECONDS = 0.05
KEY_ANCHOR_CODES = ("005930", "000660", "035420")
MIN_FULL_MATCH_RATIO = 0.80


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_int(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return int(round(raw)) if math.isfinite(raw) and raw >= 0 else None
    cleaned = str(raw).replace(",", "").strip()
    if not cleaned or cleaned in {"-", "--", "N/A", "NA", "null", "None"}:
        return None
    try:
        val = float(cleaned)
    except ValueError:
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return int(round(val))


def _parse_trade_date(raw: Any) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    m_iso = re.match(r"^(\d{4}-\d{2}-\d{2})", text)
    if m_iso:
        return m_iso.group(1)
    m_compact = re.match(r"^(\d{4})(\d{2})(\d{2})$", text)
    if m_compact:
        return f"{m_compact.group(1)}-{m_compact.group(2)}-{m_compact.group(3)}"
    return None


def _parse_korean_market_value_eok(raw: Any) -> int | None:
    """Parse strings like '1,116조 546억' or '1,925억' into KRW integer."""
    if raw is None:
        return None
    text = str(raw).replace(",", "").strip()
    if not text or text in {"-", "N/A"}:
        return None
    jo = 0
    eok = 0
    m_jo = re.search(r"(\d+)\s*조", text)
    if m_jo:
        jo = int(m_jo.group(1))
    m_eok = re.search(r"(\d+)\s*억", text)
    if m_eok:
        eok = int(m_eok.group(1))
    if jo == 0 and eok == 0:
        return None
    return (jo * 1_000_000_000_000) + (eok * 100_000_000)


def _get_json(
    session: requests.Session,
    url: str,
    *,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    last_exc: Exception | None = None
    for attempt in range(len(RETRY_DELAYS_SECONDS) + 1):
        try:
            resp = session.get(url, headers=headers, timeout=REQUEST_TIMEOUT_SECONDS)
            if resp.status_code in {429, 500, 502, 503, 504}:
                raise RuntimeError(f"HTTP {resp.status_code} from {url}")
            resp.raise_for_status()
            payload = resp.json()
            if not isinstance(payload, dict):
                raise ValueError(f"Non-object JSON from {url}")
            return payload
        except (requests.RequestException, ValueError, RuntimeError) as exc:
            last_exc = exc
            if attempt < len(RETRY_DELAYS_SECONDS):
                time.sleep(RETRY_DELAYS_SECONDS[attempt])
                continue
            raise RuntimeError(f"GET {url} 실패: {last_exc}") from None
    raise RuntimeError(f"GET {url} 실패: {last_exc}")


def _build_quote_record(
    *,
    stock_code: str,
    meta: dict[str, Any],
    price: int | None,
    market_cap: int | None,
    shares_outstanding: int | None,
    trade_date: str | None,
    source: str,
) -> dict[str, Any] | None:
    if price is None or price <= 0 or market_cap is None or market_cap <= 0:
        return None
    resolved_shares = shares_outstanding
    if resolved_shares is None or resolved_shares <= 0:
        resolved_shares = int(round(market_cap / price))
    return {
        "stock_code": stock_code,
        "corp_name": meta.get("corp_name", ""),
        "market": meta.get("market", ""),
        "price": price,
        "market_cap": market_cap,
        "shares_outstanding": resolved_shares,
        "trade_date": trade_date,
        "source": source,
    }


def fetch_naver_bulk(
    session: requests.Session,
    targets_by_code: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Fetch KOSPI/KOSDAQ market-cap tables from Naver Mobile stock API."""
    quotes: dict[str, dict[str, Any]] = {}
    for market in ("KOSPI", "KOSDAQ"):
        page = 1
        total_pages = 1
        while page <= total_pages:
            url = NAVER_BULK_URL.format(market=market, page=page, page_size=PAGE_SIZE)
            payload = _get_json(session, url)
            total_count = _parse_int(payload.get("totalCount")) or 0
            if total_count > 0:
                total_pages = max(total_pages, math.ceil(total_count / PAGE_SIZE))

            items = payload.get("stocks")
            if not isinstance(items, list) or not items:
                break

            for item in items:
                if not isinstance(item, dict):
                    continue
                code = str(item.get("itemCode") or "").strip().upper()
                meta = targets_by_code.get(code)
                if meta is None or code in quotes:
                    continue

                price = _parse_int(item.get("closePriceRaw")) or _parse_int(
                    item.get("closePrice")
                )
                market_cap = _parse_int(item.get("marketValueRaw"))
                if market_cap is None:
                    mcap_eok = _parse_int(item.get("marketValue"))
                    if mcap_eok is not None:
                        market_cap = mcap_eok * 100_000_000
                trade_date = _parse_trade_date(item.get("localTradedAt"))

                rec = _build_quote_record(
                    stock_code=code,
                    meta=meta,
                    price=price,
                    market_cap=market_cap,
                    shares_outstanding=None,
                    trade_date=trade_date,
                    source="naver_mobile",
                )
                if rec is not None:
                    quotes[code] = rec

            page += 1
            if page <= total_pages and PAGE_DELAY_SECONDS > 0:
                time.sleep(PAGE_DELAY_SECONDS)

    return quotes


def fetch_daum_bulk(
    session: requests.Session,
    targets_by_code: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Fetch KOSPI/KOSDAQ market-cap tables from Daum Finance API."""
    quotes: dict[str, dict[str, Any]] = {}
    daum_headers = {"Referer": "https://finance.daum.net/domestic/market_cap"}

    for market in ("KOSPI", "KOSDAQ"):
        page = 1
        total_pages = 1
        while page <= total_pages:
            url = DAUM_BULK_URL.format(market=market, page=page, page_size=PAGE_SIZE)
            payload = _get_json(session, url, headers=daum_headers)
            tp = _parse_int(payload.get("totalPages"))
            if tp is not None and tp > 0:
                total_pages = tp
            base_date = _parse_trade_date(payload.get("baseDate"))

            rows = payload.get("data")
            if not isinstance(rows, list) or not rows:
                break

            for row in rows:
                if not isinstance(row, dict):
                    continue
                symbol = str(row.get("symbolCode") or "").strip().upper()
                code = symbol[1:] if symbol.startswith("A") else symbol
                meta = targets_by_code.get(code)
                if meta is None or code in quotes:
                    continue

                rec = _build_quote_record(
                    stock_code=code,
                    meta=meta,
                    price=_parse_int(row.get("tradePrice")),
                    market_cap=_parse_int(row.get("marketCap")),
                    shares_outstanding=_parse_int(row.get("listedShareCount")),
                    trade_date=base_date,
                    source="daum_bulk",
                )
                if rec is not None:
                    quotes[code] = rec

            page += 1
            if page <= total_pages and PAGE_DELAY_SECONDS > 0:
                time.sleep(PAGE_DELAY_SECONDS)

    return quotes


def fetch_single_quote(
    session: requests.Session,
    code: str,
    meta: dict[str, Any],
) -> dict[str, Any] | None:
    """Fetch single-stock quote from Daum first, then Naver basic+integration."""
    # 1. Daum single quote (exact price, marketCap, listedShareCount, tradeDate in 1 request).
    try:
        daum_headers = {"Referer": f"https://finance.daum.net/quotes/A{code}"}
        dq = _get_json(
            session, DAUM_SINGLE_URL.format(code=code), headers=daum_headers
        )
        rec = _build_quote_record(
            stock_code=code,
            meta=meta,
            price=_parse_int(dq.get("tradePrice")),
            market_cap=_parse_int(dq.get("marketCap")),
            shares_outstanding=_parse_int(dq.get("listedShareCount")),
            trade_date=_parse_trade_date(dq.get("tradeDate")),
            source="daum_quote",
        )
        if rec is not None:
            return rec
    except Exception:  # noqa: BLE001
        pass

    # 2. Naver Mobile single stock basic + integration fallback.
    try:
        basic = _get_json(session, NAVER_BASIC_URL.format(code=code))
        integ = _get_json(session, NAVER_INTEG_URL.format(code=code))
        price = _parse_int(basic.get("closePriceRaw")) or _parse_int(
            basic.get("closePrice")
        )
        trade_date = _parse_trade_date(basic.get("localTradedAt"))

        market_cap: int | None = None
        for info in integ.get("totalInfos") or []:
            if isinstance(info, dict) and info.get("code") == "marketValue":
                market_cap = _parse_korean_market_value_eok(info.get("value"))
                break

        return _build_quote_record(
            stock_code=code,
            meta=meta,
            price=price,
            market_cap=market_cap,
            shares_outstanding=None,
            trade_date=trade_date,
            source="naver_quote",
        )
    except Exception:  # noqa: BLE001
        return None


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)
    os.replace(tmp_path, path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Update latest KR market price, market cap, and shares outstanding."
    )
    parser.add_argument(
        "--tickers",
        type=str,
        default="",
        help="Comma-separated 6-char stock codes for targeted single-quote update.",
    )
    parser.add_argument(
        "--provider",
        choices=("auto", "naver", "daum"),
        default="auto",
        help="Market data provider strategy (default: auto).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help=f"Output JSON path (default: {DEFAULT_OUTPUT_PATH}).",
    )
    parser.add_argument(
        "--no-merge",
        action="store_true",
        help="When --tickers is used, overwrite output instead of merging with existing file.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not MASTER_PATH.exists():
        print(f"[ERROR] 마스터 파일이 없습니다: {MASTER_PATH}", file=sys.stderr)
        return 1

    master_payload = json.loads(MASTER_PATH.read_text(encoding="utf-8"))
    companies = master_payload.get("companies") or []
    all_by_code = {c["stock_code"].upper(): c for c in companies}

    tickers_mode = bool(args.tickers.strip())
    if tickers_mode:
        requested = [
            t.strip().upper().zfill(6)
            for t in args.tickers.split(",")
            if t.strip()
        ]
        targets_by_code: dict[str, dict[str, Any]] = {}
        unknown: list[str] = []
        for code in requested:
            if code in all_by_code:
                targets_by_code[code] = all_by_code[code]
            else:
                unknown.append(code)
        if unknown:
            print(f"[WARN] kr_master.json에 없는 종목코드: {unknown}")
        if not targets_by_code:
            print("[ERROR] 조회할 유효한 종목코드가 없습니다.", file=sys.stderr)
            return 1
    else:
        targets_by_code = all_by_code

    session = requests.Session()
    session.headers.update(BASE_HEADERS)

    quotes: dict[str, dict[str, Any]] = {}
    primary_provider = args.provider

    try:
        if tickers_mode:
            print(f"1/2 지정 종목 {len(targets_by_code)}개 개별 시세 조회 중...")
            for code, meta in targets_by_code.items():
                rec = fetch_single_quote(session, code, meta)
                if rec is not None:
                    quotes[code] = rec
            primary_provider = "single_quote"
        else:
            if args.provider in ("auto", "naver"):
                print("1/3 Naver Mobile 일괄 시세 수집 중 (KOSPI/KOSDAQ)...")
                try:
                    quotes = fetch_naver_bulk(session, targets_by_code)
                    primary_provider = "naver_mobile"
                except Exception as exc:  # noqa: BLE001
                    print(f"[WARN] Naver 일괄 수집 실패: {exc}")
                    if args.provider == "naver":
                        return 1

            min_bulk_ok = int(len(targets_by_code) * MIN_FULL_MATCH_RATIO)
            if args.provider == "daum" or (
                args.provider == "auto" and len(quotes) < min_bulk_ok
            ):
                print("1b/3 Daum Finance 일괄 시세 폴백 수집 중...")
                try:
                    daum_quotes = fetch_daum_bulk(session, targets_by_code)
                    for k, v in daum_quotes.items():
                        quotes.setdefault(k, v)
                    if not quotes or len(daum_quotes) > len(quotes) / 2:
                        primary_provider = "daum_bulk"
                except Exception as exc:  # noqa: BLE001
                    print(f"[WARN] Daum 일괄 수집 실패: {exc}")
                    if args.provider == "daum":
                        return 1

            # Gap-fill any missing tickers via single-quote fallback.
            missing_codes = [c for c in targets_by_code if c not in quotes]
            if missing_codes and len(missing_codes) <= 100:
                print(f"2/3 누락 종목 {len(missing_codes)}개 개별 시세 보완 중...")
                for code in missing_codes:
                    rec = fetch_single_quote(session, code, targets_by_code[code])
                    if rec is not None:
                        quotes[code] = rec
    finally:
        session.close()

    if not tickers_mode:
        min_required = int(len(targets_by_code) * MIN_FULL_MATCH_RATIO)
        anchors_matched = sum(1 for c in KEY_ANCHOR_CODES if c in quotes)
        if len(quotes) < min_required or anchors_matched < 2:
            print(
                f"[ERROR] 안전 임계치 미달로 기존 파일 보존: "
                f"매핑 {len(quotes):,}/{len(targets_by_code):,} "
                f"(최소 {min_required:,}), 앵커 {anchors_matched}/3",
                file=sys.stderr,
            )
            return 1

    final_quotes = quotes
    if tickers_mode and not args.no_merge and args.output.exists():
        try:
            prev = json.loads(args.output.read_text(encoding="utf-8"))
            prev_quotes = prev.get("quotes")
            if isinstance(prev_quotes, dict):
                merged = dict(prev_quotes)
                merged.update(quotes)
                final_quotes = merged
        except (OSError, json.JSONDecodeError):
            pass

    final_quotes = {k: final_quotes[k] for k in sorted(final_quotes)}

    date_counts = Counter(
        q["trade_date"] for q in quotes.values() if q.get("trade_date")
    )
    trade_date = date_counts.most_common(1)[0][0] if date_counts else None

    alpha_targets = [c for c in targets_by_code if not c.isdigit()]
    alpha_matched = [c for c in alpha_targets if c in quotes]
    missing_final = sorted(c for c in targets_by_code if c not in quotes)
    match_rate = (len(quotes) / len(targets_by_code) * 100.0) if targets_by_code else 0.0

    payload = {
        "updatedAt": _utc_now_iso(),
        "tradeDate": trade_date,
        "currency": "KRW",
        "provider": primary_provider,
        "summary": {
            "totalTarget": len(targets_by_code),
            "matchedCount": len(quotes),
            "matchRatePct": round(match_rate, 2),
            "alphanumericTotal": len(alpha_targets),
            "alphanumericMatched": len(alpha_matched),
            "missingCount": len(missing_final),
            "missingCodes": missing_final,
        },
        "quotes": final_quotes,
    }
    _atomic_write_json(args.output, payload)

    print("\n" + "=" * 60)
    print("KR 일일 시세·시가총액 수집 결과")
    print("=" * 60)
    print(f"- 수집 소스       : {primary_provider}")
    print(f"- 기준 거래일     : {trade_date}")
    print(
        f"- 시세 매핑률     : {len(quotes):,} / {len(targets_by_code):,} "
        f"({match_rate:.2f}%)"
    )
    print(
        f"- 영숫자 종목코드 : {len(alpha_matched):,} / {len(alpha_targets):,} 매핑"
    )
    if missing_final:
        print(f"- 미매핑 종목     : {missing_final[:20]}")
    print(f"- 저장 경로       : {args.output}")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

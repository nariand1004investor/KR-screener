"""Collect 2-3 sentence Korean company overviews for KR-screener stocks.

Reads tickers from ``public/data/kr_screener.json``, fetches concise Korean
company overviews from Daum Finance (primary JSON API) with Naver WiseReport
(HTML fallback), sanitizes and caps descriptions at ~260 chars (2-3 sentences),
and writes compact ``public/data/kr_company_descriptions.json``.
"""

from __future__ import annotations

import argparse
import datetime
import gzip
import html
import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import requests
from bs4 import BeautifulSoup
from tqdm import tqdm

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent
DEFAULT_INPUT_PATH = ROOT_DIR / "public" / "data" / "kr_screener.json"
DEFAULT_OUTPUT_PATH = ROOT_DIR / "public" / "data" / "kr_company_descriptions.json"

DAUM_QUOTE_URL = "https://finance.daum.net/api/quotes/A{code}"
WISEREPORT_URL = "https://navercomp.wisereport.co.kr/v2/company/c1010001.aspx?cmp_cd={code}"

BASE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
}

REQUEST_TIMEOUT_SECONDS = 12
RETRY_DELAYS_SECONDS = (0.8, 2.0, 4.0)
MAX_DESCRIPTION_CHARS = 260
MAX_SENTENCES = 3
MIN_DESCRIPTION_CHARS = 10

_thread_local = threading.local()


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _get_thread_session() -> requests.Session:
    session = getattr(_thread_local, "session", None)
    if session is None:
        session = requests.Session()
        session.headers.update(BASE_HEADERS)
        _thread_local.session = session
    return session


def clean_overview_text(
    raw_text: str | None,
    *,
    max_chars: int = MAX_DESCRIPTION_CHARS,
    max_sentences: int = MAX_SENTENCES,
) -> str | None:
    """Strip HTML/excess whitespace and trim cleanly to 2-3 Korean sentences."""
    if not raw_text:
        return None

    text = html.unescape(str(raw_text))
    text = re.sub(r"<[^>]+>", " ", text)
    text = text.replace("・", "·")
    text = re.sub(r"\s+", " ", text).strip()

    if len(text) < MIN_DESCRIPTION_CHARS:
        return None

    # Split cleanly at sentence boundaries and retain up to 3 sentences within max_chars.
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    if not sentences:
        return None

    selected: list[str] = []
    for sent in sentences[:max_sentences]:
        candidate = " ".join([*selected, sent]).strip()
        if len(candidate) <= max_chars:
            selected.append(sent)
        elif not selected:
            # First sentence alone exceeds max_chars: trim cleanly at word boundary.
            clipped = sent[: max_chars - 1].rsplit(" ", 1)[0].strip()
            if len(clipped) < MIN_DESCRIPTION_CHARS:
                clipped = sent[: max_chars - 1].strip()
            return f"{clipped}…"
        else:
            break

    result = " ".join(selected).strip()
    if len(result) < MIN_DESCRIPTION_CHARS:
        return None
    return result


def _request_with_retry(
    session: requests.Session,
    url: str,
    *,
    headers: dict[str, str] | None = None,
) -> requests.Response | None:
    for attempt in range(len(RETRY_DELAYS_SECONDS) + 1):
        try:
            resp = session.get(url, headers=headers, timeout=REQUEST_TIMEOUT_SECONDS)
            if resp.status_code in (429, 500, 502, 503, 504):
                if attempt < len(RETRY_DELAYS_SECONDS):
                    time.sleep(RETRY_DELAYS_SECONDS[attempt])
                    continue
                return None
            return resp
        except requests.RequestException:
            if attempt < len(RETRY_DELAYS_SECONDS):
                time.sleep(RETRY_DELAYS_SECONDS[attempt])
                continue
            return None
    return None


def fetch_overview_for_ticker(
    ticker: str,
    *,
    delay: float,
) -> tuple[str, str | None, str]:
    """Fetch and normalize company overview for one ticker -> (ticker, text, source)."""
    session = _get_thread_session()
    if delay > 0:
        time.sleep(delay)

    # 1. Primary: Daum Finance single-quote JSON (contains FnGuide companySummary).
    daum_url = DAUM_QUOTE_URL.format(code=ticker)
    daum_resp = _request_with_retry(
        session,
        daum_url,
        headers={
            "Referer": f"https://finance.daum.net/quotes/A{ticker}",
            "Accept": "application/json, text/plain, */*",
        },
    )
    if daum_resp is not None and daum_resp.ok:
        try:
            payload = daum_resp.json()
            if isinstance(payload, dict):
                cleaned = clean_overview_text(payload.get("companySummary"))
                if cleaned:
                    return ticker, cleaned, "daum"
        except ValueError:
            pass

    # 2. Fallback: Naver WiseReport overview bullet list.
    wise_url = WISEREPORT_URL.format(code=ticker)
    wise_resp = _request_with_retry(
        session,
        wise_url,
        headers={"Referer": "https://finance.naver.com/"},
    )
    if wise_resp is not None and wise_resp.ok and wise_resp.text:
        try:
            soup = BeautifulSoup(wise_resp.text, "lxml")
            bullets = [
                li.get_text(" ", strip=True)
                for li in soup.select("ul.dot_cmp li")
                if li.get_text(" ", strip=True)
            ]
            if bullets:
                cleaned = clean_overview_text(" ".join(bullets))
                if cleaned:
                    return ticker, cleaned, "wisereport"
        except Exception:  # noqa: BLE001
            pass

    return ticker, None, "missing"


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
        description="Collect concise Korean company overviews into kr_company_descriptions.json."
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT_PATH,
        help=f"Input screener JSON path (default: {DEFAULT_INPUT_PATH}).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help=f"Output descriptions JSON path (default: {DEFAULT_OUTPUT_PATH}).",
    )
    parser.add_argument(
        "--tickers",
        type=str,
        default="",
        help="Comma-separated 6-char stock codes for pilot runs.",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Keep existing valid descriptions in --output and only fetch missing tickers.",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="Concurrent worker threads (default: 6).",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.06,
        help="Per-request sleep in seconds (default: 0.06).",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Write indented JSON instead of compact production JSON.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.input.exists():
        print(f"[ERROR] 스크리너 JSON이 없습니다: {args.input}", file=sys.stderr)
        return 1

    screener_payload = json.loads(args.input.read_text(encoding="utf-8"))
    stocks = screener_payload.get("stocks") or []
    all_tickers = [
        str(s.get("ticker") or "").strip().upper()
        for s in stocks
        if isinstance(s, dict) and s.get("ticker")
    ]
    all_set = set(all_tickers)

    if args.tickers.strip():
        requested = [
            t.strip().upper().zfill(6)
            for t in args.tickers.split(",")
            if t.strip()
        ]
        target_tickers = [t for t in requested if t in all_set]
        unknown = [t for t in requested if t not in all_set]
        if unknown:
            print(f"[WARN] kr_screener.json에 없는 종목코드: {unknown}")
    else:
        target_tickers = all_tickers

    descriptions: dict[str, str] = {}
    if args.resume and args.output.exists():
        try:
            prev = json.loads(args.output.read_text(encoding="utf-8"))
            prev_desc = prev.get("descriptions")
            if isinstance(prev_desc, dict):
                for k, v in prev_desc.items():
                    if isinstance(v, str) and len(v.strip()) >= MIN_DESCRIPTION_CHARS:
                        descriptions[str(k).strip().upper()] = v.strip()
        except (OSError, json.JSONDecodeError):
            pass

    pending = [t for t in target_tickers if t not in descriptions]
    skipped = len(target_tickers) - len(pending)

    print(
        f"기업 개요 수집 대상: 전체 {len(target_tickers):,}개 중 "
        f"기존 스킵 {skipped:,}개, 조회 {len(pending):,}개 "
        f"(workers={args.workers}, delay={args.delay}s)"
    )

    source_counts = {"daum": 0, "wisereport": 0, "missing": 0}
    if pending:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futures = {
                pool.submit(fetch_overview_for_ticker, ticker, delay=args.delay): ticker
                for ticker in pending
            }
            for fut in tqdm(
                as_completed(futures), total=len(pending), desc="기업 개요 수집", unit="종목"
            ):
                ticker, text, src = fut.result()
                source_counts[src] = source_counts.get(src, 0) + 1
                if text:
                    descriptions[ticker] = text

    sorted_descriptions = {k: descriptions[k] for k in sorted(descriptions) if descriptions[k]}
    payload = {
        "updatedAt": _utc_now_iso(),
        "totalCount": len(sorted_descriptions),
        "descriptions": sorted_descriptions,
    }
    _atomic_write_json(args.output, payload, pretty=args.pretty)

    raw_bytes = args.output.read_bytes()
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)

    matched_in_targets = sum(1 for t in target_tickers if t in sorted_descriptions)
    success_rate = (matched_in_targets / len(target_tickers) * 100.0) if target_tickers else 0.0
    alpha_targets = [t for t in target_tickers if not t.isdigit()]
    alpha_matched = [t for t in alpha_targets if t in sorted_descriptions]

    print("\n" + "=" * 60)
    print("KR 기업 개요 수집 결과")
    print("=" * 60)
    print(f"- 수집 성공률     : {matched_in_targets:,} / {len(target_tickers):,} ({success_rate:.2f}%)")
    print(f"- 소스별 분포     : {source_counts} (기존 스킵: {skipped:,})")
    print(f"- 영숫자 종목코드 : {len(alpha_matched):,} / {len(alpha_targets):,} 매핑")
    print(
        f"- 저장 경로       : {args.output} "
        f"({len(raw_bytes)/1024:,.1f} KB / gzip {len(gz_bytes)/1024:,.1f} KB)"
    )
    print("=" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Build KR listed company master table (OpenDART corpCode.xml + KRX KIND).

Outputs ``data/kr_master.json`` with 1:1 mapped ``stock_code`` (6-char) and
``corp_code`` (8-digit), filtering out preferred shares, SPACs, foreign
listings, and REITs/infrastructure funds while tagging financial institutions
with ``is_financial: true``.
"""

from __future__ import annotations

import datetime
import io
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any

import pandas as pd
import requests

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT_DIR = Path(__file__).resolve().parent.parent
OUTPUT_PATH = ROOT_DIR / "data" / "kr_master.json"

OPENDART_CORP_CODE_URL = "https://opendart.fss.or.kr/api/corpCode.xml"
KRX_KIND_CORP_LIST_URL = (
    "https://kind.krx.co.kr/corpgeneral/corpList.do"
    "?method=download&searchType=13&marketType={market_type}"
)
KRX_MARKETS: tuple[tuple[str, str, int], ...] = (
    ("KOSPI", "stockMkt", 500),
    ("KOSDAQ", "kosdaqMkt", 1000),
)

HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
}
REQUEST_TIMEOUT_SECONDS = 30
MAX_ATTEMPTS = 3

STOCK_CODE_RE = re.compile(r"^[0-9A-Z]{6}$")
CORP_CODE_RE = re.compile(r"^\d{8}$")

# Financial holding companies whose KRX industry/product fields may be generic ("기타 금융", "-").
KNOWN_FINANCIAL_HOLDING_CODES = {
    "105560",  # KB금융
    "055550",  # 신한지주
    "086790",  # 하나금융지주
    "316140",  # 우리금융지주
    "138040",  # 메리츠금융지주
    "138930",  # BNK금융지주
    "175330",  # JB금융지주
    "139130",  # iM금융지주
    "071050",  # 한국금융지주
}

TRUST_FUND_INFRA_NAME_KEYWORDS = (
    "인프라",
    "리얼티",
    "리츠",
    "펀드",
    "투융자",
    "선박",
)
TRUST_FUND_PRODUCT_KEYWORDS = ("증권투자회사", "부동산투자회사")
REIT_INFRA_PRODUCT_KEYWORDS = (
    "부동산투자회사",
    "선박투자회사",
    "사회간접자본투융자",
)
VC_PRODUCT_KEYWORDS = (
    "창업투자",
    "벤처투자",
    "벤처캐피탈",
    "벤처기업 투자",
    "창업자에 대한 투자",
    "사모투자",
    "PEF",
    "투자조합",
)
VC_NAME_SUFFIXES = ("인베스트먼트", "벤처투자", "벤처스", "창투", "IB투자")

SPOT_CHECK_CODES = (
    "005930",  # 삼성전자
    "000660",  # SK하이닉스
    "105560",  # KB금융
    "055550",  # 신한지주
    "032830",  # 삼성생명
    "006800",  # 미래에셋증권
    "086520",  # 에코프로
    "003550",  # LG
)


def load_dart_api_key(root_dir: Path) -> str:
    """Load DART_API_KEY from environment or local .env/.env.local file."""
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


def _sanitize_error_text(text: str) -> str:
    """Redact API keys from HTTP exception strings before logging."""
    return re.sub(r"crtfc_key=[^&\s'\"()]+", "crtfc_key=***", text)


def request_with_retries(
    url: str,
    *,
    params: dict[str, str] | None = None,
    description: str,
) -> requests.Response:
    """Perform HTTP GET with simple exponential backoff retries."""
    last_error: Exception | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            response = requests.get(
                url,
                params=params,
                headers=HTTP_HEADERS,
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            return response
        except requests.RequestException as exc:
            last_error = exc
            if attempt < MAX_ATTEMPTS:
                delay = float(2 ** (attempt - 1))
                print(
                    f"[WARN] {description} 요청 실패 (시도 {attempt}/{MAX_ATTEMPTS}): "
                    f"{_sanitize_error_text(str(exc))}. {delay:.0f}초 후 재시도..."
                )
                time.sleep(delay)

    raise RuntimeError(
        f"{description} 다운로드 실패 ({MAX_ATTEMPTS}회 시도): "
        f"{_sanitize_error_text(str(last_error))}"
    ) from None


def _parse_dart_error_xml(payload: bytes) -> str:
    """Extract OpenDART status/message from a non-ZIP XML error payload."""
    try:
        root = ET.fromstring(payload)
        status = (root.findtext("status") or "").strip()
        message = (root.findtext("message") or "").strip()
        if status or message:
            return f"OpenDART 오류 [{status}]: {message}"
    except ET.ParseError:
        pass
    preview = payload.decode("utf-8", errors="replace")[:300]
    return f"OpenDART 응답이 ZIP 형식이 아닙니다: {preview}"


def fetch_dart_corp_codes(api_key: str) -> tuple[dict[str, dict[str, str]], int]:
    """Download and parse OpenDART corpCode.xml keyed by 6-char stock_code."""
    print("1/3 OpenDART corpCode.xml 다운로드 중...")
    resp = request_with_retries(
        OPENDART_CORP_CODE_URL,
        params={"crtfc_key": api_key},
        description="OpenDART corpCode.xml",
    )

    if len(resp.content) < 4 or resp.content[:2] != b"PK":
        raise RuntimeError(_parse_dart_error_xml(resp.content))

    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        xml_names = [n for n in zf.namelist() if n.upper().endswith("CORPCODE.XML")]
        if not xml_names:
            raise RuntimeError("corpCode.xml ZIP 내부에서 CORPCODE.xml을 찾을 수 없습니다.")
        xml_bytes = zf.read(xml_names[0])

    root = ET.fromstring(xml_bytes)
    total_entries = 0
    by_stock_code: dict[str, dict[str, str]] = {}

    for elem in root.findall("list"):
        total_entries += 1
        stock_code = (elem.findtext("stock_code") or "").strip().upper()
        corp_code = (elem.findtext("corp_code") or "").strip()
        corp_name = (elem.findtext("corp_name") or "").strip()
        modify_date = (elem.findtext("modify_date") or "").strip()

        if not STOCK_CODE_RE.fullmatch(stock_code):
            continue
        if not CORP_CODE_RE.fullmatch(corp_code) or not corp_name:
            continue

        existing = by_stock_code.get(stock_code)
        if existing is None or modify_date > existing["modify_date"]:
            by_stock_code[stock_code] = {
                "corp_code": corp_code,
                "dart_corp_name": corp_name,
                "modify_date": modify_date,
            }

    return by_stock_code, total_entries


def _clean_cell(value: Any) -> str:
    """Convert DataFrame cell value to stripped string, handling NaN cleanly."""
    if value is None or pd.isna(value):
        return ""
    return str(value).strip()


def fetch_krx_listed() -> list[dict[str, str]]:
    """Fetch KOSPI and KOSDAQ listed company tables from KRX KIND."""
    print("2/3 KRX KIND 상장법인목록(KOSPI/KOSDAQ) 다운로드 중...")
    seen_codes: set[str] = set()
    rows: list[dict[str, str]] = []

    for market_name, market_type, min_expected_rows in KRX_MARKETS:
        url = KRX_KIND_CORP_LIST_URL.format(market_type=market_type)
        resp = request_with_retries(url, description=f"KRX KIND {market_name}")

        # pandas.read_html preserves all rows on KIND's malformed HTML where bs4+lxml drops rows.
        tables = pd.read_html(
            io.BytesIO(resp.content),
            encoding="euc-kr",
            converters={"종목코드": str},
        )
        if not tables:
            raise RuntimeError(f"KRX KIND {market_name} 응답에서 테이블을 찾지 못했습니다.")

        df = tables[0]
        if len(df) < min_expected_rows:
            raise RuntimeError(
                f"KRX KIND {market_name} 종목 수가 비정상적으로 적습니다: "
                f"{len(df)}건 (최소 기대치 {min_expected_rows}건)"
            )

        required_cols = {"회사명", "종목코드", "업종"}
        missing_cols = required_cols - set(df.columns)
        if missing_cols:
            raise RuntimeError(
                f"KRX KIND {market_name} 필수 컬럼 누락: {sorted(missing_cols)}"
            )

        for record in df.to_dict("records"):
            stock_code = _clean_cell(record.get("종목코드")).upper().zfill(6)
            if not STOCK_CODE_RE.fullmatch(stock_code):
                continue
            if stock_code in seen_codes:
                continue
            seen_codes.add(stock_code)

            rows.append(
                {
                    "stock_code": stock_code,
                    "corp_name": _clean_cell(record.get("회사명")),
                    "market": market_name,
                    "industry": _clean_cell(record.get("업종")),
                    "main_products": _clean_cell(record.get("주요제품")),
                    "listing_date": _clean_cell(record.get("상장일")),
                    "settlement_month": _clean_cell(record.get("결산월")),
                    "region": _clean_cell(record.get("지역")),
                }
            )

    return rows


def get_exclusion_reason(item: dict[str, str]) -> str | None:
    """Return exclusion reason key if stock should be excluded, else None."""
    stock_code = item["stock_code"]
    name = item["corp_name"]
    industry = item["industry"]
    prod = item["main_products"]

    if not stock_code.endswith("0"):
        return "preferred"
    if stock_code.startswith("9"):
        return "foreign"
    if "스팩" in name or "기업인수목적" in name:
        return "spac"

    is_reit_or_infra = (
        name.endswith("리츠")
        or ("리츠" in name and "메리츠" not in name and "블리츠" not in name)
        or "코크렙" in name
        or "맵스리얼티" in name
        or (
            industry == "신탁업 및 집합투자업"
            and (
                any(k in name for k in TRUST_FUND_INFRA_NAME_KEYWORDS)
                or any(k in prod for k in TRUST_FUND_PRODUCT_KEYWORDS)
            )
        )
        or any(k in prod for k in REIT_INFRA_PRODUCT_KEYWORDS)
    )
    if is_reit_or_infra:
        return "reit_infra"

    return None


def classify_financial(item: dict[str, str]) -> tuple[bool, str | None]:
    """Classify non-excluded stock into financial sector flag and category."""
    stock_code = item["stock_code"]
    name = item["corp_name"]
    industry = item["industry"]
    prod = item["main_products"]

    if industry == "은행 및 저축기관" or name.endswith("은행"):
        return True, "은행"

    if industry in {"보험업", "재 보험업"}:
        return True, "보험"

    if industry == "금융 지원 서비스업" and (
        "증권" in name or "증권업" in prod or "유가증권" in prod
    ):
        return True, "증권"

    if stock_code in KNOWN_FINANCIAL_HOLDING_CODES or (
        industry == "기타 금융업"
        and (
            "금융지주" in name
            or ("금융지주" in prod and "비금융지주" not in prod)
            or name.endswith("금융")
        )
    ):
        return True, "금융지주"

    if industry == "신탁업 및 집합투자업" and "신탁" in name:
        return True, "부동산신탁"

    if industry == "신탁업 및 집합투자업" or (
        industry == "기타 금융업"
        and (
            any(k in prod for k in VC_PRODUCT_KEYWORDS)
            or name.endswith(VC_NAME_SUFFIXES)
        )
    ):
        return True, "창투/VC"

    if industry == "기타 금융업" and (
        any(k in name for k in ("카드", "캐피탈"))
        or any(k in prod for k in ("신용카드업", "리스수수료", "리스수입"))
    ):
        return True, "여신전문"

    return False, None


def build_master() -> dict[str, Any]:
    """Merge OpenDART corpCode.xml and KRX KIND listings into master payload."""
    api_key = load_dart_api_key(ROOT_DIR)
    dart_by_stock, dart_total_entries = fetch_dart_corp_codes(api_key)
    krx_rows = fetch_krx_listed()

    print("3/3 필터링 및 OpenDART 1:1 매핑 수행 중...")
    krx_by_market = Counter(r["market"] for r in krx_rows)
    excluded_counts: Counter[str] = Counter()
    unmatched_samples: list[tuple[str, str, str]] = []
    financial_categories: Counter[str] = Counter()
    companies: list[dict[str, Any]] = []

    for item in krx_rows:
        reason = get_exclusion_reason(item)
        if reason is not None:
            excluded_counts[reason] += 1
            continue

        dart_match = dart_by_stock.get(item["stock_code"])
        if dart_match is None:
            excluded_counts["unmatched_dart"] += 1
            if len(unmatched_samples) < 10:
                unmatched_samples.append(
                    (item["stock_code"], item["market"], item["corp_name"])
                )
            continue

        is_financial, financial_category = classify_financial(item)
        if is_financial and financial_category:
            financial_categories[financial_category] += 1

        companies.append(
            {
                "stock_code": item["stock_code"],
                "corp_code": dart_match["corp_code"],
                "corp_name": item["corp_name"],
                "dart_corp_name": dart_match["dart_corp_name"],
                "market": item["market"],
                "industry": item["industry"],
                "main_products": item["main_products"],
                "listing_date": item["listing_date"],
                "settlement_month": item["settlement_month"],
                "region": item["region"],
                "is_financial": is_financial,
                "financial_category": financial_category,
            }
        )

    companies.sort(key=lambda c: c["stock_code"])

    # Enforce strict 1:1 uniqueness across both stock_code and corp_code.
    corp_code_counts = Counter(c["corp_code"] for c in companies)
    dup_corp_codes = {k: v for k, v in corp_code_counts.items() if v > 1}
    if dup_corp_codes:
        raise RuntimeError(f"중복된 corp_code 매핑이 발견되었습니다: {dup_corp_codes}")

    target_by_market = Counter(c["market"] for c in companies)
    financial_count = sum(1 for c in companies if c["is_financial"])
    non_financial_count = len(companies) - financial_count
    alphanum_count = sum(1 for c in companies if not c["stock_code"].isdigit())
    excluded_total = sum(excluded_counts.values())

    excluded_breakdown = {
        "preferred": excluded_counts.get("preferred", 0),
        "foreign": excluded_counts.get("foreign", 0),
        "spac": excluded_counts.get("spac", 0),
        "reit_infra": excluded_counts.get("reit_infra", 0),
        "unmatched_dart": excluded_counts.get("unmatched_dart", 0),
    }

    summary = {
        "dart_total_entries": dart_total_entries,
        "dart_listed_entries": len(dart_by_stock),
        "total_krx_listed": len(krx_rows),
        "krx_kospi": krx_by_market.get("KOSPI", 0),
        "krx_kosdaq": krx_by_market.get("KOSDAQ", 0),
        "excluded_total": excluded_total,
        "excluded_breakdown": excluded_breakdown,
        "final_target_count": len(companies),
        "final_kospi": target_by_market.get("KOSPI", 0),
        "final_kosdaq": target_by_market.get("KOSDAQ", 0),
        "financial_count": financial_count,
        "financial_breakdown": dict(sorted(financial_categories.items())),
        "non_financial_count": non_financial_count,
        "alphanumeric_stock_codes": alphanum_count,
    }

    payload = {
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": {
            "opendart": "corpCode.xml",
            "krx": "kind.krx.co.kr (KOSPI/KOSDAQ)",
        },
        "summary": summary,
        "companies": companies,
    }

    if unmatched_samples:
        print(f"[WARN] OpenDART 미매핑 종목 샘플: {unmatched_samples}")

    return payload


def print_summary(payload: dict[str, Any], output_path: Path) -> None:
    """Print clear Korean summary statistics and spot checks."""
    s = payload["summary"]
    ex = s["excluded_breakdown"]
    fb = s["financial_breakdown"]

    print("\n" + "=" * 60)
    print("KR 상장기업 마스터 테이블 구축 결과")
    print("=" * 60)
    print(f"- OpenDART corpCode 전체 : {s['dart_total_entries']:,}건 (상장코드 보유 {s['dart_listed_entries']:,}건)")
    print(
        f"- 전체 상장사 (KRX KIND)  : {s['total_krx_listed']:,}개 "
        f"(KOSPI {s['krx_kospi']:,} / KOSDAQ {s['krx_kosdaq']:,})"
    )
    print(f"- 제외 종목 합계          : {s['excluded_total']:,}개")
    print(f"    · 우선주 (끝자리!=0)  : {ex['preferred']:,}개")
    print(f"    · 외국주 (9로 시작)   : {ex['foreign']:,}개")
    print(f"    · 스팩 (SPAC)         : {ex['spac']:,}개")
    print(f"    · 리츠/인프라펀드     : {ex['reit_infra']:,}개")
    print(f"    · OpenDART 미매핑     : {ex['unmatched_dart']:,}개")
    print(f"- 금융업 (is_financial)   : {s['financial_count']:,}개")
    for cat, cnt in fb.items():
        print(f"    · {cat:<16s}: {cnt:,}개")
    print(f"- 비금융업                : {s['non_financial_count']:,}개")
    print(
        f"- 최종 수집 대상 수       : {s['final_target_count']:,}개 "
        f"(KOSPI {s['final_kospi']:,} / KOSDAQ {s['final_kosdaq']:,}, "
        f"영숫자 코드 {s['alphanumeric_stock_codes']:,}개)"
    )

    by_code = {c["stock_code"]: c for c in payload["companies"]}
    print("\n[주요 종목 매핑 스팟 체크]")
    for code in SPOT_CHECK_CODES:
        item = by_code.get(code)
        if not item:
            print(f"  - {code}: [누락]")
            continue
        fin_label = (
            f"금융({item['financial_category']})"
            if item["is_financial"]
            else "비금융"
        )
        print(
            f"  - {item['stock_code']} | corp_code={item['corp_code']} | "
            f"{item['market']:<6s} | {item['corp_name']} | {fin_label}"
        )

    size_kb = output_path.stat().st_size / 1024
    print(f"\n저장 완료: {output_path} ({size_kb:,.1f} KB)")
    print("=" * 60)


def main() -> None:
    payload = build_master()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print_summary(payload, OUTPUT_PATH)


if __name__ == "__main__":
    main()

"""Normalize OpenDART single-account financial statements into annual screener metrics.

Ports the core mapping, IS/CIS consolidation, standard/custom account lookup,
and balance-sheet validation rules from ``docs/ref/dart_normalizer.ts`` for
10-to-11-year annual extraction into SQLite.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Sequence

TARGET_RAW_DIVS = frozenset({"BS", "IS", "CIS", "CF"})

PREFIX_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅺⅻ]+[.)]?\s*"),
    re.compile(r"^\((?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\)\s*", re.IGNORECASE),
    re.compile(r"^(?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)[.)]\s*", re.IGNORECASE),
    re.compile(r"^(?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\s+", re.IGNORECASE),
    re.compile(r"^\(\d+\)\s*"),
    re.compile(r"^\[\d+\]\s*"),
    re.compile(r"^\d+[.)]\s*"),
    re.compile(r"^[①-⑳]\s*"),
    re.compile(r"^\([가-힣]\)\s*"),
    re.compile(r"^[가-힣][.)]\s*"),
    re.compile(r"^[·•]\s*"),
    re.compile(r"^-\s+"),
)

TRAILING_PARENS_RE = re.compile(
    r"\((?:손실|수익|결손금|매출액|영업손실|단위:원|영업|투자|재무|이익|환입|환급|감소|증가)\)$"
)


@dataclass(slots=True)
class ExtractedRow:
    """Single parsed OpenDART row for a specific calendar year."""

    account_id: str | None
    raw_name: str
    norm_name: str
    canon_name: str
    detail: str
    amount: int
    ord_num: float
    original_index: int


@dataclass(slots=True)
class YearSlice:
    """Statement buckets extracted for a single year from one annual report."""

    report_year: int
    fs_div: str
    bs: list[ExtractedRow] = field(default_factory=list)
    is_rows: list[ExtractedRow] = field(default_factory=list)
    cis_rows: list[ExtractedRow] = field(default_factory=list)
    is_source: str | None = None
    cf: list[ExtractedRow] = field(default_factory=list)

    @property
    def has_bs(self) -> bool:
        return bool(self.bs)

    @property
    def has_is(self) -> bool:
        return bool(self.is_rows)

    @property
    def has_cf(self) -> bool:
        return bool(self.cf)

    @property
    def has_any(self) -> bool:
        return self.has_bs or self.has_is or self.has_cf


@dataclass(slots=True)
class FetchedReport:
    """Raw annual report payload from OpenDART fnlttSinglAcntAll."""

    report_year: int
    fs_div: str
    rows: list[dict[str, Any]]


def parse_dart_amount(raw: Any) -> int | None:
    """Parse OpenDART numeric string (comma-separated KRW) into an integer."""
    if raw is None:
        return None
    cleaned = str(raw).replace(",", "").strip()
    if not cleaned or cleaned == "-":
        return None
    try:
        val = float(cleaned)
    except ValueError:
        return None
    if not math.isfinite(val):
        return None
    return int(round(val))


def is_standard_account_id(account_id: str | None) -> bool:
    """Return True only when OpenDART account_id is a valid XBRL standard code."""
    if not account_id:
        return False
    trimmed = str(account_id).strip()
    if not trimmed or trimmed == "-" or "표준계정코드 미사용" in trimmed:
        return False
    return True


def normalize_account_id(account_id: str | None) -> str | None:
    """Normalize standard account IDs (e.g., ``ifrs_`` -> ``ifrs-full_``)."""
    if not is_standard_account_id(account_id):
        return None
    trimmed = str(account_id).strip()
    if trimmed.startswith("ifrs_"):
        return "ifrs-full_" + trimmed[len("ifrs_") :]
    return trimmed


def normalize_account_name(name: str | None) -> str:
    """Strip numbering/bullet prefixes, remove whitespace, and lowercase."""
    raw = (name or "").strip()
    if not raw:
        return ""

    s = raw
    prev = None
    while prev != s:
        prev = s
        for pattern in PREFIX_PATTERNS:
            s = pattern.sub("", s).lstrip()

    compact = re.sub(r"\s+", "", s).lower()
    return compact or re.sub(r"\s+", "", raw).lower()


def canonical_ko_name(name: str | None) -> str:
    """Normalize Korean account name further by removing separators & trailing tags."""
    s = normalize_account_name(name)
    s = re.sub(r"[ㆍ·\-]", "", s)
    prev = None
    while prev != s:
        prev = s
        s = TRAILING_PARENS_RE.sub("", s)
    return s


def _parse_ord(raw_ord: Any, fallback_index: int) -> float:
    if raw_ord is None:
        return float(fallback_index)
    try:
        val = float(str(raw_ord).strip())
        return val if math.isfinite(val) else float(fallback_index)
    except ValueError:
        return float(fallback_index)


def extract_year_slices_from_report(
    report_year: int,
    fs_div: str,
    rows: Sequence[dict[str, Any]],
) -> dict[int, YearSlice]:
    """Extract BS, IS/CIS, and CF rows for ``report_year``, ``-1``, and ``-2``."""
    period_defs = (
        (report_year, "thstrm_amount"),
        (report_year - 1, "frmtrm_amount"),
        (report_year - 2, "bfefrmtrm_amount"),
    )
    buckets: dict[int, dict[str, list[ExtractedRow]]] = {
        yr: {"BS": [], "IS": [], "CIS": [], "CF": []} for yr, _ in period_defs
    }

    for idx, row in enumerate(rows):
        sj_div = str(row.get("sj_div") or "").strip().upper()
        if sj_div not in TARGET_RAW_DIVS:
            continue

        account_id = normalize_account_id(row.get("account_id"))
        raw_name = str(row.get("account_nm") or "").strip()
        norm_name = normalize_account_name(raw_name)
        canon_name = canonical_ko_name(raw_name)
        detail = str(row.get("account_detail") or "").strip()
        ord_num = _parse_ord(row.get("ord"), idx)

        for yr, field_name in period_defs:
            amount = parse_dart_amount(row.get(field_name))
            if amount is None:
                continue
            buckets[yr][sj_div].append(
                ExtractedRow(
                    account_id=account_id,
                    raw_name=raw_name,
                    norm_name=norm_name,
                    canon_name=canon_name,
                    detail=detail,
                    amount=amount,
                    ord_num=ord_num,
                    original_index=idx,
                )
            )

    slices: dict[int, YearSlice] = {}
    for yr, b in buckets.items():
        bs_sorted = sorted(b["BS"], key=lambda r: (r.ord_num, r.original_index))
        is_sorted = sorted(b["IS"], key=lambda r: (r.ord_num, r.original_index))
        cis_sorted = sorted(b["CIS"], key=lambda r: (r.ord_num, r.original_index))
        cf_sorted = sorted(b["CF"], key=lambda r: (r.ord_num, r.original_index))

        if is_sorted:
            chosen_is = is_sorted
            secondary_cis = cis_sorted
            is_source: str | None = "IS"
        elif cis_sorted:
            chosen_is = cis_sorted
            secondary_cis = []
            is_source = "CIS"
        else:
            chosen_is = []
            secondary_cis = []
            is_source = None

        slices[yr] = YearSlice(
            report_year=report_year,
            fs_div=fs_div,
            bs=bs_sorted,
            is_rows=chosen_is,
            cis_rows=secondary_cis,
            is_source=is_source,
            cf=cf_sorted,
        )

    return slices


def _is_excluded(row: ExtractedRow, exclude_substrings: Iterable[str]) -> bool:
    for sub in exclude_substrings:
        if sub in row.norm_name or sub in row.canon_name:
            return True
    return False


def pick_value(
    rows: Sequence[ExtractedRow],
    *,
    std_ids: Sequence[str] = (),
    exact_names: frozenset[str] = frozenset(),
    exclude_substrings: tuple[str, ...] = (),
    name_predicate: Callable[[ExtractedRow], bool] | None = None,
) -> int | None:
    """Pick first matching amount, preferring primary (non-detail) rows and standard IDs."""
    if not rows:
        return None

    primary = [r for r in rows if r.detail in ("", "-")]
    secondary = [r for r in rows if r.detail not in ("", "-")]

    for pool in (primary, secondary):
        if not pool:
            continue

        for target_id in std_ids:
            for row in pool:
                if row.account_id == target_id and not _is_excluded(
                    row, exclude_substrings
                ):
                    return row.amount

        if exact_names:
            for row in pool:
                if _is_excluded(row, exclude_substrings):
                    continue
                if row.norm_name in exact_names or row.canon_name in exact_names:
                    return row.amount

        if name_predicate is not None:
            for row in pool:
                if _is_excluded(row, exclude_substrings):
                    continue
                if name_predicate(row):
                    return row.amount

    return None


def _bs_rounding_tolerance(nums: Sequence[int]) -> int:
    """Port 1-unit filing rounding tolerance from dart_normalizer.ts."""
    if not nums or not any(n != 0 for n in nums):
        return 10
    if all(n % 1_000_000 == 0 for n in nums):
        return 1_000_000
    if all(n % 1_000 == 0 for n in nums):
        return 1_000
    return 10


def _validate_balance_sheet(
    total_assets: int | None,
    total_liabilities: int | None,
    total_equity: int | None,
    equity_and_liabilities: int | None,
) -> int | None:
    if (
        total_assets is not None
        and total_liabilities is not None
        and total_equity is not None
    ):
        tol = _bs_rounding_tolerance((total_assets, total_liabilities, total_equity))
        diff = abs(total_assets - (total_liabilities + total_equity))
        return 1 if diff <= tol else 0

    if total_assets is not None and equity_and_liabilities is not None:
        tol = _bs_rounding_tolerance((total_assets, equity_and_liabilities))
        diff = abs(total_assets - equity_and_liabilities)
        return 1 if diff <= tol else 0

    return None


def _extract_revenue(
    is_rows: Sequence[ExtractedRow],
    *,
    is_financial: bool,
) -> int | None:
    direct = pick_value(
        is_rows,
        std_ids=(
            "ifrs-full_Revenue",
            "dart_OperatingRevenue",
            "ifrs-full_RevenueFromContractsWithCustomers",
            "ifrs-full_RevenueFromSaleOfGoods",
        ),
        exact_names=frozenset(
            {
                "매출액",
                "영업수익",
                "수익",
                "수익(매출액)",
                "매출",
                "매출액(수익)",
                "영업수익(매출액)",
            }
        ),
        exclude_substrings=(
            "기타",
            "금융",
            "영업외",
            "배당",
            "이자",
            "보험",
            "수수료",
        ),
    )
    if direct is not None or not is_financial:
        return direct

    # Financial holdings / banks / IFRS 17 insurers report component top-line items.
    ins_rev = pick_value(
        is_rows,
        std_ids=("dart_OperatingIncomeInsurance", "ifrs-full_InsuranceRevenue"),
        exact_names=frozenset({"보험서비스수익", "보험수익"}),
        exclude_substrings=("재보험", "금융"),
    )
    inv_rev = pick_value(
        is_rows,
        std_ids=("ifrs-full_InvestmentIncome",),
        exact_names=frozenset({"투자서비스수익"}),
    )
    int_rev = pick_value(
        is_rows,
        std_ids=("ifrs-full_RevenueFromInterest",),
        exact_names=frozenset({"이자수익"}),
        exclude_substrings=("금융자산", "금융상품", "보험"),
    )
    fee_rev = pick_value(
        is_rows,
        std_ids=("ifrs-full_FeeAndCommissionIncome",),
        exact_names=frozenset({"수수료수익"}),
    )

    if ins_rev is not None and inv_rev is not None:
        return ins_rev + inv_rev
    if int_rev is not None:
        return int_rev + (fee_rev or 0) + (ins_rev or 0)
    if ins_rev is not None:
        return ins_rev
    return None


def _is_controlling_ni_name(row: ExtractedRow, allow_short_owner_label: bool) -> bool:
    norm = row.norm_name
    if "포괄" in norm or "비지배" in norm:
        return False
    if "지배" in norm and any(k in norm for k in ("당기순", "순이익", "순손익", "당기손익")):
        return True
    if allow_short_owner_label and row.canon_name in {
        "지배기업소유주지분",
        "지배기업의소유주지분",
        "지배기업소유주",
        "지배기업주주지분",
        "지배주주지분",
    }:
        return True
    return False


def _is_basic_eps_name(row: ExtractedRow) -> bool:
    norm = row.norm_name
    if "중단" in norm or "우선주" in norm or "우선주" in row.detail:
        return False
    if "희석" in norm and "기본" not in norm:
        return False
    return "기본" in norm and ("주당" in norm or "eps" in norm)


def extract_year_metrics(
    bs_rows: Sequence[ExtractedRow],
    is_rows: Sequence[ExtractedRow],
    cis_rows: Sequence[ExtractedRow],
    cf_rows: Sequence[ExtractedRow],
    *,
    is_source: str | None,
    is_financial: bool,
) -> dict[str, int | None]:
    """Extract standardized annual metrics from a single year's merged statements."""
    # 1. Balance Sheet
    total_assets = pick_value(
        bs_rows,
        std_ids=("ifrs-full_Assets",),
        exact_names=frozenset({"자산총계", "자산합계", "총자산"}),
    )
    total_liabilities = pick_value(
        bs_rows,
        std_ids=("ifrs-full_Liabilities",),
        exact_names=frozenset({"부채총계", "부채합계", "총부채"}),
    )
    total_equity = pick_value(
        bs_rows,
        std_ids=("ifrs-full_Equity",),
        exact_names=frozenset({"자본총계", "자본합계", "총자본"}),
    )
    controlling_equity = pick_value(
        bs_rows,
        std_ids=("ifrs-full_EquityAttributableToOwnersOfParent",),
        exact_names=frozenset(
            {
                "지배기업소유주지분",
                "지배기업의소유주지분",
                "지배기업소유지분",
                "지배기업주주지분",
                "지배기업지분",
                "지배주주지분",
                "지배기업의소유주에게귀속되는자본",
                "지배기업소유주에게귀속되는자본",
                "지배기업의소유주에게귀속되는지분",
                "지배기업소유주에게귀속되는지분",
            }
        ),
        exclude_substrings=("비지배",),
    )
    equity_and_liabilities = pick_value(
        bs_rows,
        std_ids=("ifrs-full_EquityAndLiabilities",),
        exact_names=frozenset(
            {"부채와자본총계", "자본과부채총계", "부채및자본총계", "자본및부채총계"}
        ),
    )
    is_balanced = _validate_balance_sheet(
        total_assets, total_liabilities, total_equity, equity_and_liabilities
    )

    # 2. Income Statement (IS / CIS)
    revenue = _extract_revenue(is_rows, is_financial=is_financial)
    operating_income = pick_value(
        is_rows,
        std_ids=(
            "dart_OperatingIncomeLoss",
            "ifrs-full_ProfitLossFromOperatingActivities",
        ),
        exact_names=frozenset(
            {"영업이익", "영업이익(손실)", "영업손익", "영업손실", "영업이익(영업손실)"}
        ),
        exclude_substrings=("반영전", "충당금", "영업외"),
    )
    net_income = pick_value(
        is_rows,
        std_ids=(
            "ifrs-full_ProfitLoss",
            "ifrs-full_ProfitLossFromContinuingOperations",
        ),
        exact_names=frozenset(
            {
                "당기순이익",
                "당기순이익(손실)",
                "당기순손익",
                "당기순손실",
                "연결당기순이익",
                "연결당기순이익(손실)",
                "당기이익",
            }
        ),
        exclude_substrings=("포괄", "지배", "비지배", "법인세비용차감전", "중단"),
    )

    # Controlling net income: check primary IS/CIS first, then CIS by exact XBRL ID only.
    net_income_controlling = pick_value(
        is_rows,
        std_ids=(
            "ifrs-full_ProfitLossAttributableToOwnersOfParent",
            "ifrs-full_IncomeFromContinuingOperationsAttributableToOwnersOfParent",
        ),
        name_predicate=lambda r: _is_controlling_ni_name(
            r, allow_short_owner_label=(is_source == "IS")
        ),
    )
    if net_income_controlling is None and cis_rows:
        net_income_controlling = pick_value(
            cis_rows,
            std_ids=(
                "ifrs-full_ProfitLossAttributableToOwnersOfParent",
                "ifrs-full_IncomeFromContinuingOperationsAttributableToOwnersOfParent",
            ),
        )

    eps = pick_value(
        is_rows,
        std_ids=(
            "ifrs-full_BasicEarningsLossPerShare",
            "ifrs-full_BasicEarningsLossPerShareFromContinuingOperations",
        ),
        exclude_substrings=("우선주",),
        name_predicate=_is_basic_eps_name,
    )
    if eps is None and cis_rows:
        eps = pick_value(
            cis_rows,
            std_ids=(
                "ifrs-full_BasicEarningsLossPerShare",
                "ifrs-full_BasicEarningsLossPerShareFromContinuingOperations",
            ),
            exclude_substrings=("우선주",),
        )

    # 3. Cash Flow Statement
    operating_cash_flow = pick_value(
        cf_rows,
        std_ids=("ifrs-full_CashFlowsFromUsedInOperatingActivities",),
        exact_names=frozenset(
            {
                "영업활동현금흐름",
                "영업활동으로인한현금흐름",
                "영업활동으로부터의현금흐름",
                "영업활동순현금흐름",
                "영업활동으로인한순현금흐름",
            }
        ),
    )
    investing_cash_flow = pick_value(
        cf_rows,
        std_ids=("ifrs-full_CashFlowsFromUsedInInvestingActivities",),
        exact_names=frozenset(
            {
                "투자활동현금흐름",
                "투자활동으로인한현금흐름",
                "투자활동으로부터의현금흐름",
                "투자활동순현금흐름",
                "투자활동으로인한순현금흐름",
            }
        ),
    )
    raw_capex = pick_value(
        cf_rows,
        std_ids=(
            "ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",
            "dart_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",
            "ifrs-full_PurchaseOfPropertyPlantAndEquipmentAndIntangibleAssetsClassifiedAsInvestingActivities",
        ),
        exact_names=frozenset(
            {
                "유형자산의취득",
                "유형자산취득",
                "유형자산의증가",
                "유형자산증가",
                "유형자산의매입",
                "유형자산및무형자산의취득",
            }
        ),
        exclude_substrings=("처분", "매각", "감소", "정부보조금"),
    )
    capex = abs(raw_capex) if raw_capex is not None else None

    raw_dividends = pick_value(
        cf_rows,
        std_ids=(
            "ifrs-full_DividendsPaidClassifiedAsFinancingActivities",
            "ifrs-full_DividendsPaidClassifiedAsOperatingActivities",
            "ifrs-full_DividendsPaid",
        ),
        exact_names=frozenset(
            {
                "배당금의지급",
                "배당금지급",
                "현금배당금의지급",
                "현금배당금지급",
                "현금배당의지급",
                "현금배당지급",
                "배당금지급액",
                "배당금의지급액",
                "재무활동으로분류된배당금지급",
                "주주에대한배당금지급",
                "지배기업소유주에대한배당금지급",
            }
        ),
        exclude_substrings=("신종자본", "수취", "수입", "비지배"),
    )
    dividends_paid = abs(raw_dividends) if raw_dividends is not None else None

    return {
        "revenue": revenue,
        "operating_income": operating_income,
        "net_income": net_income,
        "net_income_controlling": net_income_controlling,
        "eps": eps,
        "operating_cash_flow": operating_cash_flow,
        "investing_cash_flow": investing_cash_flow,
        "capex": capex,
        "total_assets": total_assets,
        "total_liabilities": total_liabilities,
        "total_equity": total_equity,
        "controlling_equity": controlling_equity,
        "dividends_paid": dividends_paid,
        "is_balanced": is_balanced,
    }


def merge_reports_to_yearly_records(
    reports: Sequence[FetchedReport],
    *,
    min_year: int,
    max_year: int,
    is_financial: bool,
) -> list[dict[str, Any]]:
    """Merge multi-year OpenDART reports with latest-report-wins restatement priority."""
    sorted_reports = sorted(reports, key=lambda r: r.report_year, reverse=True)
    report_slices = [
        (
            rep.report_year,
            rep.fs_div,
            extract_year_slices_from_report(rep.report_year, rep.fs_div, rep.rows),
        )
        for rep in sorted_reports
    ]

    records: list[dict[str, Any]] = []
    for yr in range(min_year, max_year + 1):
        bs_rows: list[ExtractedRow] = []
        is_rows: list[ExtractedRow] = []
        cis_rows: list[ExtractedRow] = []
        cf_rows: list[ExtractedRow] = []
        is_source: str | None = None
        bs_fs: str | None = None
        is_fs: str | None = None
        cf_fs: str | None = None
        source_years: list[int] = []

        for rep_year, fs_div, slices in report_slices:
            sl = slices.get(yr)
            if sl is None:
                continue
            if not bs_rows and sl.bs:
                bs_rows = sl.bs
                bs_fs = fs_div
                source_years.append(rep_year)
            if not is_rows and sl.is_rows:
                is_rows = sl.is_rows
                cis_rows = sl.cis_rows
                is_source = sl.is_source
                is_fs = fs_div
                source_years.append(rep_year)
            if not cf_rows and sl.cf:
                cf_rows = sl.cf
                cf_fs = fs_div
                source_years.append(rep_year)

        if not bs_rows and not is_rows and not cf_rows:
            continue

        chosen_fs_div = bs_fs or is_fs or cf_fs or "OFS"
        source_bsns_year = max(source_years) if source_years else yr
        metrics = extract_year_metrics(
            bs_rows,
            is_rows,
            cis_rows,
            cf_rows,
            is_source=is_source,
            is_financial=is_financial,
        )
        records.append(
            {
                "year": yr,
                "fs_div": chosen_fs_div,
                "is_source": is_source,
                "source_bsns_year": source_bsns_year,
                **metrics,
            }
        )

    return records

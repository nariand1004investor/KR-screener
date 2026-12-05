const NUMBER_FMT_INT = new Intl.NumberFormat("en-US");
const NUMBER_FMT_DEC1 = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

function formatKoreanScale(value: number, zeroText: string): string {
  if (value === 0) return zeroText;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);

  if (abs >= 1e12) {
    const rounded = Number((abs / 1e12).toFixed(1));
    return `${sign}${NUMBER_FMT_DEC1.format(rounded)}조`;
  }

  if (abs >= 1e8) {
    const scaled = abs / 1e8;
    if (scaled >= 100) {
      return `${sign}${NUMBER_FMT_INT.format(Math.round(scaled))}억`;
    }
    const rounded = Number(scaled.toFixed(1));
    return `${sign}${NUMBER_FMT_DEC1.format(rounded)}억`;
  }

  if (abs >= 1e4) {
    const scaled = abs / 1e4;
    if (scaled >= 100) {
      return `${sign}${NUMBER_FMT_INT.format(Math.round(scaled))}만`;
    }
    const rounded = Number(scaled.toFixed(1));
    return `${sign}${NUMBER_FMT_DEC1.format(rounded)}만`;
  }

  return `${sign}${NUMBER_FMT_INT.format(Math.round(abs))}원`;
}

export function formatKrwAmount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return formatKoreanScale(value, "0원");
}

export function formatMarketCap(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "-";
  return formatKoreanScale(value, "-");
}

export function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const sign = value < 0 ? "-" : "";
  return `${sign}${NUMBER_FMT_INT.format(Math.round(Math.abs(value)))}원`;
}

export function formatAxisKrw(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  return formatKoreanScale(value, "0");
}

export function formatExactKrw(value: number): string {
  if (!Number.isFinite(value)) return "-";
  if (value === 0) return "0원";
  const sign = value < 0 ? "-" : "";
  return `${sign}${NUMBER_FMT_INT.format(Math.round(Math.abs(value)))}원`;
}

export function formatUpdatedAt(dateOrIso: string): string {
  const trimmed = dateOrIso.trim();
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    return `${year}년 ${month}월 ${day}일`;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return dateOrIso;
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(parsed);
}

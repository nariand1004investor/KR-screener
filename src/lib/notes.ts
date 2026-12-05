export const NOTES_STORAGE_KEY = "kr_screener_notes_v1";

export type NoteStatus = "watch" | "hold" | "pass";

export interface TickerNote {
  status: NoteStatus | null;
  memo: string;
  updatedAt: string;
}

export type NotesMap = Record<string, TickerNote>;

export interface NotesBackupPayload {
  version: 1;
  exportedAt: string;
  notes: NotesMap;
}

export interface MergeNotesResult {
  notes: NotesMap;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  totalValidInFile: number;
}

export const NOTE_STATUS_LABELS: Record<NoteStatus, string> = {
  watch: "관심",
  hold: "보류",
  pass: "패스",
};

export function isValidNoteStatus(value: unknown): value is NoteStatus {
  return value === "watch" || value === "hold" || value === "pass";
}

export function normalizeTickerKey(ticker: string): string {
  return ticker.trim().toUpperCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseTimestampMs(isoString: string): number {
  const ms = Date.parse(isoString);
  return Number.isFinite(ms) ? ms : 0;
}

export function sanitizeNote(raw: unknown): TickerNote | null {
  if (!isPlainObject(raw)) return null;

  const status: NoteStatus | null = isValidNoteStatus(raw.status)
    ? raw.status
    : null;
  const memo = typeof raw.memo === "string" ? raw.memo.trim() : "";

  if (status === null && memo === "") {
    return null;
  }

  let updatedAt = new Date().toISOString();
  if (typeof raw.updatedAt === "string") {
    const parsedMs = Date.parse(raw.updatedAt);
    if (Number.isFinite(parsedMs)) {
      updatedAt = new Date(parsedMs).toISOString();
    }
  }

  return {
    status,
    memo,
    updatedAt,
  };
}

export function sanitizeNotesMap(raw: unknown): NotesMap {
  if (!isPlainObject(raw)) return {};

  const result: NotesMap = {};
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = normalizeTickerKey(rawKey);
    if (!key) continue;

    const sanitized = sanitizeNote(rawValue);
    if (!sanitized) continue;

    const existing = result[key];
    if (
      !existing ||
      parseTimestampMs(sanitized.updatedAt) > parseTimestampMs(existing.updatedAt)
    ) {
      result[key] = sanitized;
    }
  }

  return result;
}

export function loadNotesFromStorage(): NotesMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(NOTES_STORAGE_KEY);
    if (!raw || !raw.trim()) return {};
    return sanitizeNotesMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveNotesToStorage(notes: NotesMap): void {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(notes).length === 0) {
      window.localStorage.removeItem(NOTES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notes));
    }
  } catch {
    // Ignore localStorage quota or restricted-context write failures.
  }
}

export function deleteTickerNote(prev: NotesMap, ticker: string): NotesMap {
  const key = normalizeTickerKey(ticker);
  if (!key || !(key in prev)) return prev;

  const next = { ...prev };
  delete next[key];
  return next;
}

export function upsertTickerNote(
  prev: NotesMap,
  ticker: string,
  status: NoteStatus | null,
  memo: string,
  updatedAt = new Date().toISOString()
): NotesMap {
  const key = normalizeTickerKey(ticker);
  if (!key) return prev;

  const validStatus = isValidNoteStatus(status) ? status : null;
  const cleanedMemo = memo.trim();

  if (validStatus === null && cleanedMemo === "") {
    return deleteTickerNote(prev, key);
  }

  const parsedMs = Date.parse(updatedAt);
  const safeUpdatedAt = Number.isFinite(parsedMs)
    ? new Date(parsedMs).toISOString()
    : new Date().toISOString();

  return {
    ...prev,
    [key]: {
      status: validStatus,
      memo: cleanedMemo,
      updatedAt: safeUpdatedAt,
    },
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatNoteDate(isoString: string): string {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(
    d.getDate()
  )} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function getNotesBackupFilename(date = new Date()): string {
  return `kr-screener-notes-${date.getFullYear()}-${pad2(
    date.getMonth() + 1
  )}-${pad2(date.getDate())}.json`;
}

export function buildNotesBackupPayload(notes: NotesMap): NotesBackupPayload {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    notes: sanitizeNotesMap(notes),
  };
}

export function downloadNotesBackup(notes: NotesMap): string {
  const payload = buildNotesBackupPayload(notes);
  const filename = getNotesBackupFilename();
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
  return filename;
}

export function parseNotesBackupJson(
  rawText: string
): { ok: true; notes: NotesMap } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "올바른 JSON 파일이 아닙니다." };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: "유효하지 않은 메모 백업 파일 형식입니다." };
  }

  if (parsed.version !== 1) {
    return {
      ok: false,
      error: "지원하지 않는 백업 파일 버전입니다. (version: 1 필요)",
    };
  }

  if (!isPlainObject(parsed.notes)) {
    return {
      ok: false,
      error: "백업 파일에 유효한 notes 항목이 포함되어 있지 않습니다.",
    };
  }

  return {
    ok: true,
    notes: sanitizeNotesMap(parsed.notes),
  };
}

export function mergeNotes(
  existing: NotesMap,
  incoming: NotesMap
): MergeNotesResult {
  const merged: NotesMap = { ...existing };
  const entries = Object.entries(incoming);
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  for (const [rawKey, incomingNote] of entries) {
    const key = normalizeTickerKey(rawKey);
    if (!key) continue;

    const current = merged[key];
    if (!current) {
      merged[key] = incomingNote;
      importedCount += 1;
      continue;
    }

    if (
      parseTimestampMs(incomingNote.updatedAt) >
      parseTimestampMs(current.updatedAt)
    ) {
      merged[key] = incomingNote;
      updatedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  return {
    notes: merged,
    importedCount,
    updatedCount,
    skippedCount,
    totalValidInFile: entries.length,
  };
}

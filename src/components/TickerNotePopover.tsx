"use client";

import { useEffect, useRef, useState } from "react";
import { Ban, Clock, Star, StickyNote, Trash2, X } from "lucide-react";
import {
  formatNoteDate,
  NOTE_STATUS_LABELS,
  type NoteStatus,
  type TickerNote,
} from "@/lib/notes";

interface TickerNotePopoverProps {
  ticker: string;
  company: string;
  top: number;
  left: number;
  note?: TickerNote;
  onSave: (ticker: string, status: NoteStatus | null, memo: string) => void;
  onDelete: (ticker: string) => void;
  onClose: () => void;
}

const STATUS_OPTIONS: {
  value: NoteStatus;
  label: string;
  Icon: typeof Star;
  activeClass: string;
  idleClass: string;
}[] = [
  {
    value: "watch",
    label: NOTE_STATUS_LABELS.watch,
    Icon: Star,
    activeClass:
      "border-emerald-500 bg-emerald-50 text-emerald-700 font-semibold ring-1 ring-emerald-500/20",
    idleClass:
      "border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:bg-emerald-50/50 hover:text-emerald-700",
  },
  {
    value: "hold",
    label: NOTE_STATUS_LABELS.hold,
    Icon: Clock,
    activeClass:
      "border-amber-500 bg-amber-50 text-amber-700 font-semibold ring-1 ring-amber-500/20",
    idleClass:
      "border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:bg-amber-50/50 hover:text-amber-700",
  },
  {
    value: "pass",
    label: NOTE_STATUS_LABELS.pass,
    Icon: Ban,
    activeClass:
      "border-slate-500 bg-slate-100 text-slate-700 font-semibold ring-1 ring-slate-500/20",
    idleClass:
      "border-slate-200 bg-white text-slate-600 hover:border-slate-400 hover:bg-slate-50 hover:text-slate-700",
  },
];

export default function TickerNotePopover({
  ticker,
  company,
  top,
  left,
  note,
  onSave,
  onDelete,
  onClose,
}: TickerNotePopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState<NoteStatus | null>(note?.status ?? null);
  const [memo, setMemo] = useState<string>(note?.memo ?? "");

  useEffect(() => {
    setStatus(note?.status ?? null);
    setMemo(note?.memo ?? "");
    textareaRef.current?.focus();
  }, [ticker, note]);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popoverRef.current?.contains(target)) return;
      if (target?.closest?.("[data-note-trigger]")) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const handleToggleStatus = (nextStatus: NoteStatus) => {
    setStatus((prev) => (prev === nextStatus ? null : nextStatus));
  };

  const handleSaveClick = () => {
    onSave(ticker, status, memo);
    onClose();
  };

  const handleDeleteClick = () => {
    onDelete(ticker);
    onClose();
  };

  const updatedLabel = note?.updatedAt ? formatNoteDate(note.updatedAt) : "";

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`${ticker} 개인 메모`}
      data-note-popover={ticker}
      style={{ top, left }}
      className="fixed z-50 w-[336px] overflow-hidden rounded-xl border border-slate-200 bg-white text-xs shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <StickyNote className="h-3.5 w-3.5 shrink-0 text-[#1d68b8]" />
          <span className="shrink-0 font-bold text-[#1d68b8]">{ticker}</span>
          <span className="shrink-0 text-slate-300">&middot;</span>
          <span className="truncate font-medium text-slate-600" title={company}>
            {company || "-"}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="메모 창 닫기"
          className="shrink-0 rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="space-y-3 p-3.5">
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-500">상태 태그</span>
            {status && (
              <button
                type="button"
                onClick={() => setStatus(null)}
                className="text-[10.5px] text-slate-400 hover:text-slate-600"
              >
                선택 해제
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {STATUS_OPTIONS.map((opt) => {
              const Icon = opt.Icon;
              const isSelected = status === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleToggleStatus(opt.value)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition-colors ${
                    isSelected ? opt.activeClass : opt.idleClass
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <label
              htmlFor={`ticker-note-memo-${ticker}`}
              className="font-semibold text-slate-500"
            >
              메모
            </label>
            <span className="text-[10.5px] text-slate-400">Ctrl+Enter 저장</span>
          </div>
          <textarea
            id={`ticker-note-memo-${ticker}`}
            ref={textareaRef}
            rows={4}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                handleSaveClick();
              }
            }}
            placeholder="왜 관심·보류·패스했는지 간단히 메모하세요..."
            className="w-full resize-none rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="min-w-0 truncate text-[11px] text-slate-400 tabular-nums">
            {updatedLabel ? `수정 ${updatedLabel}` : "새 메모"}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {Boolean(note) && (
              <button
                type="button"
                onClick={handleDeleteClick}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700"
              >
                <Trash2 className="h-3 w-3" />
                <span>삭제</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSaveClick}
              className="rounded-md bg-[#1d68b8] px-3 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#175496]"
            >
              저장
            </button>
          </div>
        </div>
      </div>

      <div className="border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 text-[10.5px] text-slate-400">
        내 브라우저에만 저장되며 다른 사람에게 보이지 않습니다.
      </div>
    </div>
  );
}

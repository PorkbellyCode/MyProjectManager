"use client";

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { fadeUpDelay } from "@/lib/motion";
import { cn } from "@/lib/utils";

const toggle =
  "flex w-full items-center gap-3.5 rounded-[10px] text-left outline-none transition-colors hover:bg-sunken focus-visible:ring-[3px] focus-visible:ring-ring/40";

/** AI 검토 묶음: 요약 줄(버튼)과, 펼치면 보이는 안쪽 행들. 기본은 접힘. `head`는 요약 줄 안쪽, `children`은 안쪽 행들(서버에서 그려 넘긴다). */
export function AiReviewFold({ head, children }: { head: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <>
      <button type="button" className={cn(toggle, "py-3")} aria-expanded={open} aria-controls={panel} onClick={() => setOpen((v) => !v)}>
        {head}
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-faint transition-transform", open && "rotate-90")} />
      </button>
      <ol id={panel} hidden={!open} className="ml-3.5 flex flex-col border-l border-line pl-4">
        {children}
      </ol>
    </>
  );
}

/**
 * 활동 이력 섹션: 머리(제목 + 개수 + 펼치기/접기 버튼)는 늘 보이고, 안쪽 목록은 기본 접힘.
 * `children`(목록)은 서버에서 그려 넘긴다.
 */
export function HistorySection({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <section aria-label="활동 이력" className="rise flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-6" style={fadeUpDelay(3)}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">
          활동 이력 <span className="font-normal text-muted-text">({count})</span>
        </h2>
        <button
          type="button"
          className="inline-flex items-center rounded-[8px] px-2.5 py-1 text-sm text-muted-text outline-none transition-colors hover:bg-sunken hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:min-h-11"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "접기" : "펼치기"}
        </button>
      </div>
      <div id={panel} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

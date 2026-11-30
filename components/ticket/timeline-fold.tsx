"use client";

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

const toggle =
  "group/fold flex w-full items-center gap-3.5 rounded-[10px] text-left outline-none transition-colors hover:bg-sunken focus-visible:ring-[3px] focus-visible:ring-ring/40";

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

/** 오래된 활동: 접힌 동안은 숨기고, 버튼으로 펼친다. 버튼은 목록 맨 아래. */
export function OlderActivity({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <li className="flex flex-col">
      <ol id={panel} hidden={!open} className="flex flex-col">
        {children}
      </ol>
      <button
        type="button"
        className={cn(toggle, "justify-center py-2.5 text-sm text-muted-text hover:text-text")}
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "이전 활동 접기" : `이전 활동 ${count}건 더 보기`}
      </button>
    </li>
  );
}

"use client";

import { useState, useTransition } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { rereviewAction } from "@/app/p/[projectId]/tickets/actions";

/**
 * "AI 다시 검토": 지금 내용으로 AI 검토 결과만 다시 만든다(인터뷰는 다시 돌리지 않는다).
 * 작업이 돌고 있는 동안(`pending`)은 진행 표시만 보이고, 끝나면 화면이 새 결과로 바뀐다(Poller).
 */
export function RereviewButton({ projectId, ticketId, pending }: { projectId: string; ticketId: string; pending: boolean }) {
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (pending) {
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-[13px] text-muted-text">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        AI 검토 결과를 다시 만드는 중…
      </span>
    );
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 rounded-[8px] pointer-coarse:h-11"
        disabled={busy}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const res = await rereviewAction(projectId, ticketId).catch(() => null);
            if (!res || !res.ok) {
              const message = res?.error ?? "연결이 끊겼어요. 잠시 뒤에 다시 시도해 주세요.";
              setError(message);
              toast.error(message);
            }
          });
        }}
      >
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
        AI 다시 검토
      </Button>
      {error && (
        <span role="alert" className="text-[13px] text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}

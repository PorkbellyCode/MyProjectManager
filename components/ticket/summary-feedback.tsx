"use client";

import { useState, useTransition } from "react";
import { Loader2, ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { clearSummaryRatingAction, rateSummaryAction } from "@/app/p/[projectId]/tickets/actions";
import type { FeedbackResult } from "@/app/p/[projectId]/tickets/schemas";
import { FEEDBACK_REASONS, FEEDBACK_REASON_LABEL, NOTE_MAX } from "@/lib/feedback/constants";
import type { FeedbackReason } from "@/lib/db/schema/review";
import type { SummaryFeedback } from "@/lib/feedback/service";
import { cn } from "@/lib/utils";

const GENERIC_ERROR = "연결이 끊겼어요. 잠시 뒤에 다시 시도해 주세요.";

/**
 * AI 검토 결과 평가(👍/👎). 같은 버튼을 다시 누르면 취소, 반대 버튼은 바꾸기.
 * 👎를 남기면 이유·한 줄 메모 영역이 열린다(둘 다 선택). 평가할 수 없는 결과(judgmentId null)면 아무것도 그리지 않는다.
 * 서버 액션이 돌려준 개수·내 평가로 바로 그린다(알림·활동 이력은 없다).
 */
export function SummaryFeedbackBar({ projectId, ticketId, initial }: { projectId: string; ticketId: string; initial: SummaryFeedback }) {
  const [fb, setFb] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState(false);
  const [reason, setReason] = useState<FeedbackReason | null>(initial.mine?.reason ?? null);
  const [note, setNote] = useState(initial.mine?.note ?? "");

  if (!fb.judgmentId) return null;
  const mine = fb.mine?.rating ?? null;

  function run(fn: () => Promise<FeedbackResult>, after?: (f: SummaryFeedback) => void) {
    setError(null);
    startTransition(async () => {
      let res: FeedbackResult;
      try {
        res = await fn();
      } catch {
        res = { ok: false, code: "error", error: GENERIC_ERROR };
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setFb(res.feedback);
      after?.(res.feedback);
    });
  }

  function rate(rating: "up" | "down") {
    setThanks(false);
    if (mine === rating) {
      run(() => clearSummaryRatingAction(projectId, ticketId), () => {
        setReason(null);
        setNote("");
      });
      return;
    }
    run(
      () => rateSummaryAction(projectId, ticketId, { rating }),
      () => {
        setReason(null);
        setNote("");
        if (rating === "up") setThanks(true);
      },
    );
  }

  function sendDetail() {
    run(
      () => rateSummaryAction(projectId, ticketId, { rating: "down", reason, note }),
      () => setThanks(true),
    );
  }

  const toggle = (rating: "up" | "down", Icon: typeof ThumbsUp, label: string, count: number) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={mine === rating}
      aria-label={`${label} ${count}`}
      disabled={pending}
      onClick={() => rate(rating)}
      className={cn("rounded-full tabular-nums", mine === rating && "border-brand bg-surface font-semibold text-text")}
    >
      <Icon aria-hidden />
      {count}
    </Button>
  );

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span id={`fb-q-${ticketId}`} className="text-sm text-muted-text">
          이 AI 검토 결과가 도움이 됐나요?
        </span>
        <div role="group" aria-labelledby={`fb-q-${ticketId}`} className="flex items-center gap-2">
          {toggle("up", ThumbsUp, "도움이 됐어요", fb.up)}
          {toggle("down", ThumbsDown, "아쉬웠어요", fb.down)}
        </div>
        {pending && <Loader2 className="size-4 animate-spin text-muted-text" aria-hidden />}
      </div>

      {mine === "down" && (
        <div className="flex flex-col gap-2.5" role="group" aria-label="아쉬웠던 점">
          <span className="text-sm text-muted-text">어떤 점이 아쉬웠나요?</span>
          <div className="flex flex-wrap gap-2">
            {FEEDBACK_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={reason === r}
                onClick={() => setReason(reason === r ? null : r)}
                className={cn(
                  "rounded-full border px-3 py-1 text-[13px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:min-h-11",
                  reason === r ? "border-brand bg-surface font-medium text-text" : "border-line text-muted-text hover:text-text",
                )}
              >
                {FEEDBACK_REASON_LABEL[r]}
              </button>
            ))}
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              sendDetail();
            }}
          >
            <Input
              aria-label="한 줄 메모(선택)"
              placeholder="한 줄 메모(선택)"
              maxLength={NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="min-w-0 flex-1 basis-60 rounded-[10px] bg-surface"
            />
            <Button type="submit" variant="outline" size="sm" disabled={pending} className="rounded-[10px]">
              보내기
            </Button>
          </form>
        </div>
      )}

      {thanks && (
        <p role="status" className="text-sm text-muted-text">
          의견 고마워요
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

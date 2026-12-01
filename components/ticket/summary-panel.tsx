import { AiIcon } from "@/components/review/ai-icon";
import { aiScopeStyle, providerName } from "@/components/review/ai-frame";
import type { SummaryView } from "@/lib/tickets/detail";
import { formatStamp } from "@/lib/datetime";
import { cn } from "@/lib/utils";
import type { SummaryFeedback } from "@/lib/feedback/service";
import { MarkdownView } from "./markdown";
import { RereviewButton } from "./rereview-button";
import { SummaryFeedbackBar } from "./summary-feedback";

/** AI 검토 결과 마크다운의 "> 인터뷰 없이 제출됨" 줄은 위의 표시와 겹치므로 화면에서만 뺀다(저장된 글은 그대로). */
const withoutOriginOnlyNote = (md: string) => md.replace(/\n*^> 인터뷰 없이 제출됨$\n*/m, "\n\n").trim();

/**
 * AI 검토 결과(상세 맨 위). 인터뷰 없이 만든 결과는 "인터뷰 없이 제출됨" 표시가 붙는다.
 * 아래에 평가(👍/👎)가 붙는다(평가할 수 없는 결과면 숨김).
 * 작성자·리드에게는 "AI 다시 검토" 버튼이 붙는다(`canRereview`). 원문을 고친 뒤에는 "원문이 이 결과 이후에 수정됐어요."가 흐리게 보인다(안내만, 강제 아님).
 * AI가 만든 글이라 사람이 고치지 않는다(예전에 고친 결과는 "요청자가 고침" 표시와 함께 그대로 보인다). 아직 만들어지는 중이면 자리표시를 보인다.
 */
export function SummaryPanel({
  summary,
  provider,
  pending: generating,
  feedback,
  projectId,
  ticketId,
  originalEditedAt,
  canRereview = false,
  rereviewPending = false,
  failure = null,
}: {
  summary: SummaryView | null;
  provider: string | null;
  pending: boolean;
  feedback: SummaryFeedback;
  projectId: string;
  ticketId: string;
  /** 원문(제목·본문·카테고리·대상)을 마지막으로 고친 시각. */
  originalEditedAt?: Date | null;
  /** 다시 검토 버튼을 보일까(작성자·리드, 제출된 티켓, summarizer 키 있음). */
  canRereview?: boolean;
  /** 결과를 (다시) 만드는 작업이 돌고 있다. */
  rereviewPending?: boolean;
  /** 마지막 (다시) 만들기가 실패로 끝났다. */
  failure?: { at: Date; message: string } | null;
}) {
  const stale = !!summary && !!originalEditedAt && originalEditedAt.getTime() > summary.createdAt.getTime();
  const edited = !!summary?.editedAt;
  const name = providerName(provider);

  return (
    <section
      aria-label="AI 검토 결과"
      className={cn("rise flex flex-col gap-4 rounded-[14px] border p-6", edited ? "border-line bg-surface" : "ai-scope border-ai-ring bg-ai-tint")}
      style={edited ? undefined : aiScopeStyle(provider)}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {edited ? (
          <span className="text-sm font-semibold">AI 검토 결과</span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ai-text">
            <AiIcon />
            AI 검토 결과
          </span>
        )}
        {!edited && name && <span className="text-xs text-muted-text">{name}</span>}
        {summary?.generatedFrom === "original_only" && (
          <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-muted-text">인터뷰 없이 제출됨</span>
        )}
        {edited && <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs text-muted-text">요청자가 고침</span>}
        {(canRereview || rereviewPending) && (summary || !rereviewPending) && (
          <div className="ml-auto">
            {canRereview ? (
              <RereviewButton projectId={projectId} ticketId={ticketId} pending={rereviewPending} />
            ) : (
              <span role="status" className="text-[13px] text-muted-text">
                AI 검토 결과를 다시 만드는 중…
              </span>
            )}
          </div>
        )}
      </div>
      {failure && (
        <p role="alert" className="-mt-2 text-[13px] text-destructive">
          {summary ? "AI 다시 검토에 실패했어요" : "AI 검토 결과를 만들지 못했어요"} ({formatStamp(failure.at)}): {failure.message}
          {summary ? " 아래는 이전 결과예요." : ""} 잠시 뒤에 다시 시도해 주세요.
        </p>
      )}
      {stale && <p className="-mt-2 text-[13px] text-faint">원문이 이 결과 이후에 수정됐어요.</p>}

      {!summary ? (
        <p className="text-[15px] leading-[1.75] text-muted-text" role="status">
          {generating || rereviewPending
            ? "AI 검토 결과를 만들고 있어요. 잠시만 기다려 주세요."
            : failure
              ? "보여줄 AI 검토 결과가 없어요."
              : "AI 검토 결과가 없어요."}
        </p>
      ) : (
        <MarkdownView source={summary.generatedFrom === "original_only" ? withoutOriginOnlyNote(summary.markdown) : summary.markdown} className="mpm-summary" />
      )}

      {summary && feedback.judgmentId && (
        <SummaryFeedbackBar key={feedback.judgmentId} projectId={projectId} ticketId={ticketId} initial={feedback} />
      )}
    </section>
  );
}

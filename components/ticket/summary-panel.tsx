import { AiIcon } from "@/components/review/ai-icon";
import { aiScopeStyle, providerName } from "@/components/review/ai-frame";
import type { SummaryView } from "@/lib/tickets/detail";
import { cn } from "@/lib/utils";
import type { SummaryFeedback } from "@/lib/feedback/service";
import { MarkdownView } from "./markdown";
import { SummaryFeedbackBar } from "./summary-feedback";

/** AI 검토 결과 마크다운의 "> 인터뷰 없이 제출됨" 줄은 위의 표시와 겹치므로 화면에서만 뺀다(저장된 글은 그대로). */
const withoutOriginOnlyNote = (md: string) => md.replace(/\n*^> 인터뷰 없이 제출됨$\n*/m, "\n\n").trim();

/**
 * AI 검토 결과(상세 맨 위). 인터뷰 없이 만든 결과는 "인터뷰 없이 제출됨" 표시가 붙는다.
 * 아래에 평가(👍/👎)가 붙는다(평가할 수 없는 결과면 숨김).
 * AI가 만든 글이라 사람이 고치지 않는다(예전에 고친 결과는 "요청자가 고침" 표시와 함께 그대로 보인다). 아직 만들어지는 중이면 자리표시를 보인다.
 */
export function SummaryPanel({
  summary,
  provider,
  pending: generating,
  feedback,
  projectId,
  ticketId,
}: {
  summary: SummaryView | null;
  provider: string | null;
  pending: boolean;
  feedback: SummaryFeedback;
  projectId: string;
  ticketId: string;
}) {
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
      </div>

      {!summary ? (
        <p className="text-[15px] leading-[1.75] text-muted-text" role="status">
          {generating ? "AI 검토 결과를 만들고 있어요. 잠시만 기다려 주세요." : "AI 검토 결과가 없어요."}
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

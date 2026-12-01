import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { isSubmittedStatus } from "@/lib/tickets/visibility";
import { ticketSummaries, tickets } from "@/lib/db/schema";
import { classifyAiError } from "@/lib/ai/errors";
import { getActiveProfile } from "@/lib/agents/profiles";
import { UNKNOWN_VALUE } from "@/lib/agents/interview";
import {
  computeFillRate,
  renderSummaryMarkdown,
  SummaryResult,
  type SummaryData,
  summarizeSystem,
  UNKNOWN_TEXT,
} from "@/lib/agents/summarize";
import { insertJudgment, invoke, ticketPrompt, type JudgmentBase, type ReviewDeps } from "@/lib/review/pipeline";
import { getRequiredFields, loadAnswered, renderAnswered } from "@/lib/review/records";

/**
 * 제출된 티켓의 AI 검토 결과(요약)를 만든다(요청자 원문 + 인터뷰 답변). 인터뷰 기록이 있으면 `interview`, 없으면 `original_only`.
 * - 마크다운은 코드가 만든다. 모델은 요약과 항목 값만 답한다.
 * - 채움률은 코드가 계산하고, "모르겠어요"로 답한 항목은 "알 수 없음", 목록에 없는 항목은 버린다.
 * - 긴급도는 `urgencyNote` 참고 문구로만 남고 티켓의 긴급도는 건드리지 않는다.
 * - 예전에 요청자가 고친 결과(editedAt)는 다시 쓰지 않는다. 실패하면 판단 `failed`를 남기고 던진다(작업 재시도).
 */
export async function summarizeTicket(db: Db, ticketId: string, deps: ReviewDeps = {}): Promise<void> {
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
  if (!t || !isSubmittedStatus(t.status)) return;
  const [existing] = await db.select().from(ticketSummaries).where(eq(ticketSummaries.ticketId, ticketId));
  if (existing?.editedAt) return;

  const answered = await loadAnswered(db, ticketId);
  const generatedFrom = answered.length > 0 ? ("interview" as const) : ("original_only" as const);
  const fields = await getRequiredFields(db, t.projectId, t.category);
  const profile = await getActiveProfile(db, t.projectId, "summarizer");
  const base: JudgmentBase = {
    projectId: t.projectId,
    ticketId: t.id,
    stage: null,
    role: "summarizer",
    profile,
    input: { title: t.title, body: t.body, category: t.category, urgency: t.urgency, generatedFrom },
  };
  const prompt = [ticketPrompt(t), "", "## 인터뷰 기록", renderAnswered(answered)].join("\n");

  let res;
  try {
    res = await invoke(db, t, profile, summarizeSystem(profile.instructions, fields), SummaryResult, deps, prompt);
  } catch (err) {
    await insertJudgment(db, base, { status: "failed", error: classifyAiError(err).message });
    throw err;
  }

  const keys = new Set(fields.map((f) => f.key));
  const given = new Map(res.parsed.fields.map((x) => [x.key, x.value]));
  const values: Record<string, string | null> = {};
  for (const f of fields) values[f.key] = given.get(f.key) ?? null;
  for (const a of answered) if (a.value === UNKNOWN_VALUE && keys.has(a.fillsKey)) values[a.fillsKey] = UNKNOWN_TEXT;
  const result: SummaryData = {
    summary: res.parsed.summary,
    fields: values,
    fillRate: computeFillRate(fields, values),
    urgencyNote: res.parsed.urgencyNote?.trim() || null,
  };
  const markdown = renderSummaryMarkdown({ result, fields, generatedFrom, urgency: t.urgency });
  const data = { ...result, fieldDefs: fields };

  await db.transaction(async (tx) => {
    await insertJudgment(tx, base, { status: "ok", output: res.output, normalized: result, run: res });
    await tx
      .insert(ticketSummaries)
      .values({ ticketId, markdown, data, generatedFrom })
      .onConflictDoUpdate({
        target: ticketSummaries.ticketId,
        set: { markdown, data, generatedFrom },
        // 그 사이 요청자가 고쳤다면 덮어쓰지 않는다.
        setWhere: sql`${ticketSummaries.editedAt} is null`,
      });
  });
}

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
import { enqueueIndex } from "@/lib/search/index-ticket";
import { getRequiredFields, loadAnswered, renderAnswered } from "@/lib/review/records";

/**
 * 제출된 티켓의 AI 검토 결과(요약)를 만든다(요청자 원문 + 인터뷰 답변). 인터뷰 답이 하나도 없으면 아무것도 하지 않는다
 * (예전 `original_only` 결과는 데이터로만 남고 화면에 보이지 않는다).
 * - 마크다운은 코드가 만든다. 모델은 요약과 항목 값만 답한다.
 * - 채움률은 코드가 계산하고, "모르겠어요"로 답한 항목은 "알 수 없음", 목록에 없는 항목은 버린다.
 * - 긴급도는 `urgencyNote` 참고 문구로만 남고 티켓의 긴급도는 건드리지 않는다.
 * - 예전에 요청자가 고친 결과(editedAt)는 다시 쓰지 않는다. 단 사람이 "AI 다시 검토"를 요청한 경우(`force`)는 덮어쓰고 고침 표시를 지운다. 실패하면 판단 `failed`를 남기고 던진다(작업 재시도).
 */
export async function summarizeTicket(
  db: Db,
  ticketId: string,
  deps: ReviewDeps = {},
  opts: { force?: boolean } = {},
): Promise<void> {
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
  if (!t || !isSubmittedStatus(t.status)) return;
  const [existing] = await db.select().from(ticketSummaries).where(eq(ticketSummaries.ticketId, ticketId));
  if (existing?.editedAt && !opts.force) return;

  const answered = await loadAnswered(db, ticketId);
  // 인터뷰 답이 없으면 원문을 다시 옮겨 적을 뿐이라 AI를 부르지 않는다(형준 결정 2026-12-02).
  if (answered.length === 0) return;
  const generatedFrom = "interview" as const;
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
    // 결과 생성 시각(createdAt)도 새로 찍는다: 화면이 "원문이 이 결과 이후에 수정됐어요"를 이 시각과 비교한다.
    const generatedAt = new Date();
    await tx
      .insert(ticketSummaries)
      .values({ ticketId, markdown, data, generatedFrom, createdAt: generatedAt })
      .onConflictDoUpdate({
        target: ticketSummaries.ticketId,
        set: { markdown, data, generatedFrom, createdAt: generatedAt, ...(opts.force ? { editedAt: null, editedBy: null } : {}) },
        // 그 사이 요청자가 고쳤다면 덮어쓰지 않는다(다시 검토를 요청한 경우는 제외).
        ...(opts.force ? {} : { setWhere: sql`${ticketSummaries.editedAt} is null` }),
      });
    // 정리본이 검색 글에 들어가므로 색인을 다시 만든다(위에서 제출된 티켓만 여기까지 온다).
    await enqueueIndex(tx, ticketId);
  });
}

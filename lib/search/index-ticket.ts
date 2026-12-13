import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db";
import { jobs, ticketEmbeddings, ticketSummaries, tickets } from "@/lib/db/schema";
import { enqueue } from "@/lib/jobs/queue";
import { submittedOnly } from "@/lib/tickets/visibility";
import { createSearchClient, type SearchClient } from "./client";

/**
 * 색인 작업은 검색(2초)보다 느긋하게 기다린다. 서비스가 0대로 멈춰 있다가 깨어나 모델을 올리는 시간까지 담는다.
 * 작업 핸들러 제한 시간(120초)보다 충분히 짧고, 색인은 큐에서 다른 작업 뒤로 밀리므로 검토를 막지 않는다.
 */
export const INDEX_TIMEOUT_MS = 45_000;

/** 처음 쓸 때 만든다. */
let cachedIndexClient: SearchClient | undefined;
const indexClient = () => (cachedIndexClient ??= createSearchClient({ timeoutMs: INDEX_TIMEOUT_MS }));
export const indexSearchClient: SearchClient = {
  get enabled() {
    return indexClient().enabled;
  },
  analyze: (texts) => indexClient().analyze(texts),
  embed: (texts, kind) => indexClient().embed(texts, kind),
};

export type IndexResult = "indexed" | "skipped" | "unavailable";

/** 색인할 글: 제목 + 본문 + (있으면) 최신 AI 정리본. */
export function indexText(t: { title: string; body: string }, summaryMarkdown?: string | null): string {
  return `${t.title}\n${t.body}${summaryMarkdown ? `\n${summaryMarkdown}` : ""}`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * 티켓 하나의 검색 색인(형태소 토큰 + 임베딩)을 만든다.
 * - 같은 글(content_hash)로 이미 색인돼 있으면 서비스를 부르지 않고 `skipped`. `force`면 해시를 무시하고 다시 만든다(모델이 바뀐 뒤 "다시 만들기").
 * - 서비스가 `null`을 주면(둘 중 하나라도) 아무것도 쓰지 않고 `unavailable`. 부르는 쪽(작업 처리기)이 던져 재시도한다.
 * - 행은 두 호출이 모두 성공한 뒤에만 쓰므로, 행이 있다는 것은 토큰과 임베딩이 같은 해시로 다 있다는 뜻이다.
 * - 없는 티켓·제출 전 티켓은 `skipped`.
 */
export async function indexTicket(
  db: Db,
  ticketId: string,
  client: SearchClient = indexSearchClient,
  opts: { force?: boolean } = {},
): Promise<IndexResult> {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, ticketId), submittedOnly()));
  if (!t) return "skipped";
  const [summary] = await db.select({ markdown: ticketSummaries.markdown }).from(ticketSummaries).where(eq(ticketSummaries.ticketId, ticketId));
  const text = indexText(t, summary?.markdown);
  const contentHash = sha256(text);

  if (!opts.force) {
    const [row] = await db.select({ hash: ticketEmbeddings.contentHash }).from(ticketEmbeddings).where(eq(ticketEmbeddings.ticketId, ticketId));
    if (row?.hash === contentHash && t.searchTokens !== null) return "skipped";
  }

  const [tokens, emb] = await Promise.all([client.analyze([text]), client.embed([text], "passage")]);
  const vector = emb?.vectors[0];
  if (!tokens || !emb || !vector || !tokens[0]) return "unavailable";

  const values = { projectId: t.projectId, model: emb.model, dim: vector.length, embedding: vector, contentHash, updatedAt: new Date() };
  await db.transaction(async (tx) => {
    await tx.update(tickets).set({ searchTokens: tokens[0].join(" ") }).where(eq(tickets.id, ticketId));
    await tx
      .insert(ticketEmbeddings)
      .values({ ticketId, ...values })
      .onConflictDoUpdate({ target: ticketEmbeddings.ticketId, set: values });
  });
  return "indexed";
}

export const indexPayload = z.object({ ticketId: z.string().uuid(), force: z.boolean().optional() });

/**
 * `ticket.index` 작업 처리.
 * - 검색 서비스가 설정되지 않았으면(`client.enabled === false`, 환경 변수 없음) 재시도해도 소용없으니 아무것도 안 하고 끝낸다.
 *   설정이 있는데 실패(`unavailable`)하면 던져서 작업 큐가 재시도하게 한다.
 */
export async function runIndexJob(db: Db, payload: unknown, client: SearchClient = indexSearchClient): Promise<void> {
  const { ticketId, force } = indexPayload.parse(payload);
  if (client.enabled === false) return;
  const r = await indexTicket(db, ticketId, client, { force });
  if (r === "unavailable") throw new Error("검색 서비스를 쓸 수 없어요(색인 재시도)");
}

/** 티켓 색인 작업을 큐에 넣는다. 바뀐 내용과 같은 트랜잭션(tx)에서 부른다. */
export const enqueueIndex = (tx: Db, ticketId: string, force?: boolean) =>
  enqueue(tx, "ticket.index", force ? { ticketId, force: true } : { ticketId });

/**
 * 프로젝트의 제출된 티켓 전부를 강제로 다시 색인하도록 큐에 넣는다(모델을 바꾼 뒤 관리자 "다시 만들기"). 새로 넣은 작업 수를 돌려준다.
 * - 한 트랜잭션에서, 작업은 INSERT … SELECT 한 문장으로 넣는다.
 * - 이미 대기·실행 중인 색인 작업이 있는 티켓은 새로 넣지 않는다(두 번 눌러도 겹치지 않음).
 *   그중 대기 중인 작업은 force로 바꿔 모델이 바뀐 뒤에도 다시 만들게 한다.
 */
/** 제출된 티켓마다 force 색인 작업을 넣는다. queued = 새로 넣은 수, alreadyQueued = 이미 대기·실행 중이라 건너뛴 수. */
export async function reindexProject(db: Db, projectId: string): Promise<{ queued: number; alreadyQueued: number }> {
  const inProject = and(eq(tickets.projectId, projectId), submittedOnly());
  const ticketIdOf = sql`(${jobs.payload} ->> 'ticketId')`;
  const openIndexJob = and(eq(jobs.kind, "ticket.index"), inArray(jobs.status, ["pending", "running"]));
  return db.transaction(async (tx) => {
    await tx
      .update(jobs)
      .set({ payload: sql`${jobs.payload} || '{"force": true}'::jsonb` })
      .where(
        and(
          eq(jobs.kind, "ticket.index"),
          eq(jobs.status, "pending"),
          sql`${ticketIdOf} in (select ${tickets.id}::text from ${tickets} where ${inProject})`,
        ),
      );
    const inserted = await tx
      .insert(jobs)
      .select(
        tx
          // insert … select는 표의 열을 정의 순서대로 모두 골라야 한다(나머지는 기본값과 같은 값).
          .select({
            id: sql`gen_random_uuid()`.as("id"),
            kind: sql`'ticket.index'`.as("kind"),
            payload: sql`jsonb_build_object('ticketId', ${tickets.id}, 'force', true)`.as("payload"),
            status: sql`'pending'`.as("status"),
            attempts: sql`0`.as("attempts"),
            lastError: sql`null`.as("last_error"),
            runAfter: sql`now()`.as("run_after"),
            createdAt: sql`now()`.as("created_at"),
            updatedAt: sql`now()`.as("updated_at"),
          })
          .from(tickets)
          .where(
            and(
              inProject,
              sql`not exists (select 1 from ${jobs} where ${openIndexJob} and ${ticketIdOf} = ${tickets.id}::text)`,
            ),
          ),
      )
      .returning({ id: jobs.id });
    const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(tickets).where(inProject);
    return { queued: inserted.length, alreadyQueued: total - inserted.length };
  });
}

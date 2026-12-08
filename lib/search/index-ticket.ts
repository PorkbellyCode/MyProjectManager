import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db";
import { ticketEmbeddings, ticketSummaries, tickets } from "@/lib/db/schema";
import { enqueue } from "@/lib/jobs/queue";
import { submittedOnly } from "@/lib/tickets/visibility";
import { createSearchClient, type SearchClient } from "./client";

/** 색인 작업은 검색(2초)보다 느긋하게 기다린다(Global Constraint: 10초). 처음 쓸 때 만든다. */
let cachedIndexClient: SearchClient | undefined;
export const indexSearchClient: SearchClient = {
  get enabled() {
    return (cachedIndexClient ??= createSearchClient({ timeoutMs: 10_000 })).enabled;
  },
  analyze: (texts) => (cachedIndexClient ??= createSearchClient({ timeoutMs: 10_000 })).analyze(texts),
  embed: (texts, kind) => (cachedIndexClient ??= createSearchClient({ timeoutMs: 10_000 })).embed(texts, kind),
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

/** 프로젝트의 제출된 티켓 전부를 강제로 다시 색인하도록 큐에 넣는다(모델을 바꾼 뒤 관리자 "다시 만들기"). 개수를 돌려준다. */
export async function reindexProject(db: Db, projectId: string): Promise<number> {
  const rows = await db.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.projectId, projectId), submittedOnly()));
  for (const r of rows) await enqueueIndex(db, r.id, true);
  return rows.length;
}

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { ticketEmbeddings, tickets, user, projects } from "@/lib/db/schema";
import { createTestDb } from "../helpers/db";
import { seedOrganization } from "../helpers/seed";

type Rows = { rows: Record<string, unknown>[] };
const run = async (db: Db, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Rows;

describe("유사 티켓 검색 스키마", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });
  afterAll(() => close());

  it("임베딩 저장·코사인 거리·word_similarity·search_tokens 반영", async () => {
    await db.insert(user).values({ id: "u1", name: "u", email: "u@x.com" });
    const [p] = await db
      .insert(projects)
      .values({ organizationId: (await seedOrganization(db, "o")).id, name: "p", repoUrl: "https://github.com/a/b" })
      .returning();
    const [t] = await db
      .insert(tickets)
      .values({ projectId: p.id, number: 1, authorId: "u1", title: "로그인 오류", body: "결제 화면", category: "defect" })
      .returning();
    await db.insert(ticketEmbeddings).values({
      ticketId: t.id, projectId: p.id, model: "m", dim: 3, embedding: [1, 0, 0], contentHash: "h",
    });
    const [row] = await db.select().from(ticketEmbeddings);
    expect(row.embedding).toEqual([1, 0, 0]);
    const d = await run(db, sql`select embedding <=> '[0,1,0]'::vector as d from ticket_embeddings`);
    expect(Number(d.rows[0].d)).toBeCloseTo(1);
    const w = await run(db, sql`select word_similarity('로그인', ${sql`(coalesce(title,'') || ' ' || coalesce(body,''))`}) as w from tickets`);
    expect(Number(w.rows[0].w)).toBeGreaterThan(0.5);
    await db.update(tickets).set({ searchTokens: "kiwi 토큰" });
    const m = await run(db, sql`select 1 from tickets where search_vector @@ to_tsquery('simple', 'kiwi')`);
    expect(m.rows).toHaveLength(1);
    // 토큰이 있어도 원문 어절(제목·본문)은 그대로 남는다: 서비스가 꺼졌을 때 공백 분리 질의도 맞아야 한다
    const n = await run(db, sql`select 1 from tickets where search_vector @@ to_tsquery('simple', '결제')`);
    expect(n.rows).toHaveLength(1);
    // 뽑을 토큰이 없어 ''로 저장돼도 원문으로 찾힌다
    await db.update(tickets).set({ searchTokens: "" });
    const e = await run(db, sql`select 1 from tickets where search_vector @@ to_tsquery('simple', '로그인')`);
    expect(e.rows).toHaveLength(1);
  });
});

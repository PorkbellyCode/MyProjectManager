import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { ticketEmbeddings, tickets } from "@/lib/db/schema";
import type { TicketStatus } from "@/lib/db/schema/tickets";
import type { SearchClient } from "@/lib/search/client";
import { searchTickets } from "@/lib/tickets/list";

// 명령 팔레트 검색(searchTickets)이 하이브리드 검색(형태소·글자 유사도·임베딩)을 쓰는지.

let db: Db;
let close: () => Promise<void>;
let projectId: string;
let meId: string;
let otherId: string;
let seq = 0;
const t: Record<string, { id: string; number: number }> = {};

/** 가짜 검색 서비스. 정한 질의에만 토큰·벡터를 주고, 나머지는 null(서비스 실패와 같음). embed 호출은 spy로 센다. */
function fakeClient(opts: { tokens?: Record<string, string[]>; vectors?: Record<string, number[]> } = {}) {
  return {
    analyze: vi.fn(async (texts: string[]) => {
      const out = texts.map((x) => opts.tokens?.[x]);
      return out.every((x) => x) ? (out as string[][]) : null;
    }),
    embed: vi.fn(async (texts: string[], kind: "query" | "passage") => {
      expect(kind).toBe("query");
      const out = texts.map((x) => opts.vectors?.[x]);
      return out.every((x) => x) ? { model: "m-1", vectors: out as number[][] } : null;
    }),
  } satisfies SearchClient;
}

async function addTicket(
  key: string,
  p: { title: string; body?: string; tokens?: string | null; status?: TicketStatus; authorId?: string; vector?: number[] },
) {
  const [row] = await db
    .insert(tickets)
    .values({
      projectId,
      number: ++seq,
      authorId: p.authorId ?? meId,
      title: p.title,
      body: p.body ?? "",
      category: "defect",
      status: p.status ?? "queued",
      searchTokens: p.tokens ?? null,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, seq)),
    })
    .returning();
  if (p.vector) {
    await db.insert(ticketEmbeddings).values({
      ticketId: row.id,
      projectId,
      model: "m-1",
      dim: p.vector.length,
      embedding: p.vector,
      contentHash: `h-${seq}`,
    });
  }
  t[key] = { id: row.id, number: row.number };
}

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  const me = await signUp(auth, "me@palette.test", "나");
  const other = await signUp(auth, "other@palette.test", "남");
  meId = me.id;
  otherId = other.id;
  const made = await makeProject(db, auth, "palette", me.id);
  projectId = made.project.id;
  await addMember(auth, made.orgId, other.id, "developer");

  await addTicket("date", { title: "날짜를 고정하면 바뀜", tokens: "날짜 고정 바뀌" });
  await addTicket("rec", { title: "녹음 버튼이 안 눌려요", tokens: "녹음 버튼 안 눌리", vector: [0, 1, 0] });
  await addTicket("sem", { title: "기록 시작이 안 돼요", tokens: "기록 시작 안 되", vector: [1, 0, 0] });
  await addTicket("far", { title: "전혀 다른 화면 문제", tokens: "전혀 다르 화면 문제", vector: [0, 0, 1] });
  await addTicket("otherDraft", { title: "날짜를 고정하면 바뀜 남의 초안", tokens: "날짜 고정 바뀌 초안", status: "draft", authorId: otherId, vector: [1, 0, 0] });
  await addTicket("myDraft", { title: "날짜 고정 내 초안", tokens: "날짜 고정 내 초안", status: "draft" });
  // 제목 포함 우선 정렬용: titleHit은 제목에 "화면 깨짐"이 있고 오래됨, bodyHit은 본문에만 있고 세 갈래 모두 맞음(더 최근).
  await addTicket("titleHit", { title: "설정 화면 깨짐", body: "설정에서 보면 이상해요" });
  await addTicket("bodyHit", { title: "레이아웃 문제", body: "화면 깨짐 화면 깨짐", tokens: "레이아웃 문제 화면 깨짐 화면 깨짐", vector: [0, 0, 0, 1] });
});
afterAll(async () => {
  await close();
});

const search = (query: string, client: SearchClient) => searchTickets(db, { projectId, userId: meId, query, client });
const idsOf = (rs: { id: string }[]) => rs.map((r) => r.id);

describe("searchTickets (명령 팔레트, 하이브리드)", () => {
  test("조사가 달라도 형태소로 찾는다: '날짜가' → '날짜를 고정하면…'. 3글자라 임베딩은 부르지 않는다", async () => {
    const client = fakeClient({ tokens: { 날짜가: ["날짜"] }, vectors: { 날짜가: [1, 0, 0] } });
    const rs = await search("날짜가", client);
    expect(idsOf(rs)).toContain(t.date.id);
    expect(client.embed).not.toHaveBeenCalled();
  });

  test("띄어쓰기만 다른 말은 글자 유사도로 찾는다: '녹음버튼' → '녹음 버튼…'. 4글자라 임베딩을 부른다", async () => {
    const client = fakeClient();
    const rs = await search("녹음버튼", client);
    expect(idsOf(rs)[0]).toBe(t.rec.id);
    expect(client.embed).toHaveBeenCalledTimes(1);
  });

  test("서비스가 응답하지 않으면(null) 글자 검색 결과만 낸다", async () => {
    const nullClient: SearchClient = { analyze: async () => null, embed: async () => null };
    expect(idsOf(await search("녹음버튼", nullClient))).toEqual([t.rec.id]);
  });

  test("임베딩 갈래는 가까운 벡터만: 같은 뜻(sem)은 나오고 먼 벡터(rec·far)는 안 나온다", async () => {
    const q = "음성 메모 저장";
    const client = fakeClient({ vectors: { [q]: [1, 0, 0] } });
    const rs = idsOf(await search(q, client));
    expect(rs[0]).toBe(t.sem.id);
    expect(rs).not.toContain(t.rec.id);
    expect(rs).not.toContain(t.far.id);
  });

  test("번호 검색(#12·12)이 먼저다", async () => {
    const client = fakeClient();
    expect(idsOf(await search(`#${t.rec.number}`, client))).toEqual([t.rec.id]);
    expect(idsOf(await search(String(t.rec.number), client))).toEqual([t.rec.id]);
    expect(await search(`#${t.otherDraft.number}`, client)).toEqual([]);
    expect(client.analyze).not.toHaveBeenCalled();
    expect(client.embed).not.toHaveBeenCalled();
  });

  test("제목에 질의가 그대로 든 티켓이 하이브리드 순위보다 위", async () => {
    const q = "화면 깨짐";
    const client = fakeClient({ tokens: { [q]: ["화면", "깨짐"] }, vectors: { [q]: [0, 0, 0, 1] } });
    const rs = idsOf(await search(q, client));
    expect(rs.slice(0, 2)).toEqual([t.titleHit.id, t.bodyHit.id]);
  });

  test("남의 작성 중(draft)은 안 나오고 내 작성 중은 나온다", async () => {
    const client = fakeClient({ tokens: { "날짜 고정": ["날짜", "고정"] }, vectors: { "날짜 고정": [1, 0, 0] } });
    const rs = idsOf(await search("날짜 고정", client));
    expect(rs).toContain(t.date.id);
    expect(rs).toContain(t.myDraft.id);
    expect(rs).not.toContain(t.otherDraft.id);
  });

  test("반환 모양은 TicketHit 그대로", async () => {
    const rs = await search("녹음버튼", fakeClient());
    expect(rs[0]).toEqual({ id: t.rec.id, number: t.rec.number, title: "녹음 버튼이 안 눌려요", status: "queued" });
  });
});

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/db";
import { makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { ticketEmbeddings, tickets } from "@/lib/db/schema";
import type { TicketStatus } from "@/lib/db/schema/tickets";
import type { SearchClient } from "@/lib/search/client";
import { and, eq } from "drizzle-orm";
import { submittedOnly } from "@/lib/tickets/visibility";
import { hybridTicketSearch, searchSimilarTickets } from "@/lib/tickets/search";

let db: Db;
let close: () => Promise<void>;
let projectId: string;
let otherProjectId: string;
let authorId: string;
let seq = 0;
const ids: Record<string, string> = {};

/** 서비스 대신 쓰는 가짜 클라이언트. 미리 정한 질의에만 토큰·벡터를 돌려주고 나머지는 null. */
function fakeClient(opts: { tokens?: Record<string, string[]>; vectors?: Record<string, number[]>; model?: string }): SearchClient {
  return {
    analyze: async (texts) => {
      const out = texts.map((t) => opts.tokens?.[t]);
      return out.every((x) => x) ? (out as string[][]) : null;
    },
    embed: async (texts, kind) => {
      expect(kind).toBe("query");
      const out = texts.map((t) => opts.vectors?.[t]);
      return out.every((x) => x) ? { model: opts.model ?? "m-1", vectors: out as number[][] } : null;
    },
  };
}
const nullClient: SearchClient = { analyze: async () => null, embed: async () => null };

async function addTicket(
  key: string,
  p: { projectId?: string; title: string; body?: string; tokens?: string; status?: TicketStatus; vector?: number[]; model?: string },
) {
  const pid = p.projectId ?? projectId;
  const [t] = await db
    .insert(tickets)
    .values({
      projectId: pid,
      number: ++seq,
      authorId,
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
      ticketId: t.id,
      projectId: pid,
      model: p.model ?? "m-1",
      dim: p.vector.length,
      embedding: p.vector,
      contentHash: `h-${seq}`,
    });
  }
  ids[key] = t.id;
  return t;
}

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  const lead = await signUp(auth, "lead@search.test", "리드");
  authorId = lead.id;
  projectId = (await makeProject(db, auth, "search-a", lead.id)).project.id;
  otherProjectId = (await makeProject(db, auth, "search-b", lead.id)).project.id;

  await addTicket("date", { title: "날짜를 고정하면 바뀜", tokens: "날짜 고정 바뀌" });
  await addTicket("rec", { title: "녹음 버튼이 안 눌려요", tokens: "녹음 버튼 안 눌리", vector: [0, 1, 0] });
  await addTicket("sem", { title: "기록 시작이 안 돼요", tokens: "기록 시작 안 되", vector: [1, 0, 0] });
  await addTicket("oldModel", { title: "전혀 상관없는 제목", tokens: "전혀 상관없 제목", vector: [1, 0, 0], model: "m-old" });
  // 범위 밖: 다른 프로젝트, 작성 중, 제출 없이 철회
  await addTicket("otherProject", { projectId: otherProjectId, title: "날짜를 고정하면 바뀜", tokens: "날짜 고정 바뀌", vector: [1, 0, 0] });
  await addTicket("draft", { title: "날짜를 고정하면 바뀜 초안", tokens: "날짜 고정 바뀌 초안", status: "draft", vector: [1, 0, 0] });
  await addTicket("aiResolved", { title: "날짜를 고정하면 바뀜 해결", tokens: "날짜 고정 바뀌 해결", status: "withdrawn_ai_resolved", vector: [1, 0, 0] });
});
afterAll(async () => {
  await close();
});

const idsOf = (rs: { id: string }[]) => rs.map((r) => r.id);

describe("searchSimilarTickets (하이브리드)", () => {
  test("조사가 달라도 형태소 토큰으로 keyword 갈래에서 찾는다", async () => {
    const client = fakeClient({ tokens: { "날짜가 바뀌어요": ["날짜", "바뀌"] } });
    const rs = await searchSimilarTickets(db, projectId, "날짜가 바뀌어요", undefined, 5, client);
    expect(idsOf(rs)).toEqual([ids.date]);
    expect(rs[0].matchedBy).toEqual(["keyword"]);
  });

  test("띄어쓰기만 다른 말은 trigram 갈래에서 찾는다", async () => {
    const rs = await searchSimilarTickets(db, projectId, "녹음버튼", undefined, 5, nullClient);
    expect(idsOf(rs)).toEqual([ids.rec]);
    expect(rs[0].matchedBy).toEqual(["trigram"]);
  });

  test("말이 달라도 같은 뜻이면 vector 갈래로만 찾고, 다른 model 벡터는 무시한다", async () => {
    const q = "음성 메모 저장 실패";
    const client = fakeClient({ tokens: { [q]: ["음성", "메모", "저장", "실패"] }, vectors: { [q]: [1, 0, 0] } });
    const rs = await searchSimilarTickets(db, projectId, q, undefined, 5, client);
    expect(rs[0].id).toBe(ids.sem);
    expect(rs[0].matchedBy).toEqual(["vector"]);
    expect(idsOf(rs)).not.toContain(ids.oldModel);
  });

  test("질의 벡터와 model이 다르면 vector 갈래는 아무것도 내지 않는다", async () => {
    const q = "음성 메모 저장 실패";
    const client = fakeClient({ vectors: { [q]: [1, 0, 0] }, model: "m-new" });
    expect(await searchSimilarTickets(db, projectId, q, undefined, 5, client)).toEqual([]);
  });

  test("서비스가 전부 null이어도 keyword(공백 분리)·trigram 결과가 나온다", async () => {
    const rs = await searchSimilarTickets(db, projectId, "날짜를 고정", undefined, 5, nullClient);
    expect(idsOf(rs)).toEqual([ids.date]);
    expect(rs[0].matchedBy).toEqual(["keyword", "trigram"]);
  });

  test("다른 프로젝트·제출 안 된 티켓·자기 자신은 나오지 않는다", async () => {
    const client = fakeClient({ tokens: { "날짜가 바뀌어요": ["날짜", "바뀌"] }, vectors: { "날짜가 바뀌어요": [1, 0, 0] } });
    const all = idsOf(await searchSimilarTickets(db, projectId, "날짜가 바뀌어요", undefined, 10, client));
    expect(all).toContain(ids.date);
    for (const k of ["otherProject", "draft", "aiResolved", "oldModel"]) expect(all).not.toContain(ids[k]);
    const noSelf = idsOf(await searchSimilarTickets(db, projectId, "날짜가 바뀌어요", ids.date, 10, client));
    expect(noSelf).not.toContain(ids.date);
    for (const k of ["otherProject", "draft", "aiResolved", "oldModel"]) expect(noSelf).not.toContain(ids[k]);
  });

  test("세 갈래 모두 맞으면 matchedBy에 다 붙고 rank는 RRF 점수, 기존 필드는 유지된다", async () => {
    const q = "녹음 버튼";
    const client = fakeClient({ tokens: { [q]: ["녹음", "버튼"] }, vectors: { [q]: [0, 1, 0] } });
    const rs = await searchSimilarTickets(db, projectId, q, undefined, 5, client);
    expect(rs[0]).toMatchObject({
      id: ids.rec,
      title: "녹음 버튼이 안 눌려요",
      status: "queued",
      closeReason: null,
      assigneeName: null,
      linkedRefs: [],
      matchedBy: ["keyword", "trigram", "vector"],
    });
    expect(rs[0].rank).toBeCloseTo(3 / 61, 10);
    // vector 갈래 2위(sem)는 1/(60+2)
    const sem = rs.find((r) => r.id === ids.sem);
    expect(sem?.matchedBy).toEqual(["vector"]);
    expect(sem?.rank).toBeCloseTo(1 / 62, 10);
    // 점수 내림차순
    expect(rs.map((r) => r.rank)).toEqual([...rs.map((r) => r.rank)].sort((a, b) => b - a));
  });

  test("결과마다 본문 앞부분(excerpt, 공백 접기, 최대 300자)을 함께 돌려준다", async () => {
    const q = "녹음 버튼";
    const client = fakeClient({ tokens: { [q]: ["녹음", "버튼"] }, vectors: { [q]: [0, 1, 0] } });
    const rs = await searchSimilarTickets(db, projectId, q, undefined, 5, client);
    const rec = rs.find((r) => r.id === ids.rec)!;
    expect(typeof rec.excerpt).toBe("string");
    expect(rec.excerpt.length).toBeLessThanOrEqual(300);
    expect(rec.excerpt).not.toMatch(/\s{2,}|\n/);
  });

  test("limit만큼만 돌려준다", async () => {
    const q = "녹음 버튼";
    const client = fakeClient({ tokens: { [q]: ["녹음", "버튼"] }, vectors: { [q]: [0, 1, 0] } });
    expect(await searchSimilarTickets(db, projectId, q, undefined, 1, client)).toHaveLength(1);
  });

  test("tsquery 문법 문자가 섞인 질의도 throw하지 않는다", async () => {
    const q = "a & b | !c :*";
    await expect(searchSimilarTickets(db, projectId, q, undefined, 5, nullClient)).resolves.toEqual([]);
    const evil = fakeClient({ tokens: { [q]: ["a&b", "|", "!c", ":*", "'", "\\"] } });
    await expect(searchSimilarTickets(db, projectId, q, undefined, 5, evil)).resolves.toBeInstanceOf(Array);
  });

  test("빈 질의는 서비스를 부르지 않고 빈 배열", async () => {
    const client = { analyze: vi.fn(async () => null), embed: vi.fn(async () => null) } satisfies SearchClient;
    expect(await searchSimilarTickets(db, projectId, "   ", undefined, 5, client)).toEqual([]);
    expect(client.analyze).not.toHaveBeenCalled();
    expect(client.embed).not.toHaveBeenCalled();
  });
});

describe("hybridTicketSearch maxDistance", () => {
  const q = "음성 메모 저장 실패";
  const client = fakeClient({ vectors: { [q]: [1, 0, 0] } });

  test("maxDistance를 주면 먼 벡터(rec, 거리 1)는 빠지고 가까운 벡터(sem, 거리 0)는 남는다", async () => {
    const scope = and(eq(tickets.projectId, projectId), submittedOnly())!;
    const ids1 = idsOf(await hybridTicketSearch(db, scope, q, { client, limit: 10, maxDistance: 0.5 }));
    expect(ids1).toContain(ids.sem);
    expect(ids1).not.toContain(ids.rec);
  });

  test("중복 확인 경로(searchSimilarTickets)는 거리 기준이 없어 먼 벡터도 후보로 남는다", async () => {
    const all = idsOf(await searchSimilarTickets(db, projectId, q, undefined, 10, client));
    expect(all).toContain(ids.sem);
    expect(all).toContain(ids.rec);
  });
});

describe("서비스가 꺼졌을 때의 대체 검색(색인된 티켓)", () => {
  let pid: string;
  const DUP_TITLE = "요약 화면에서 날짜가 하루씩 밀려 보여요";
  beforeAll(async () => {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@fallback.test", "리드");
    pid = (await makeProject(db, auth, "search-fallback", lead.id)).project.id;
    await addTicket("indexedDate", { projectId: pid, title: "요약에서 날짜가 하루 밀려요", tokens: "요약 날짜 하루 밀리" });
    await addTicket("dupOrigin", {
      projectId: pid,
      title: DUP_TITLE,
      body:
        "어제 녹음한 메모를 열어 보면 요약 카드 위쪽에 찍힌 날짜가 실제로 녹음한 날보다 하루 앞서 있습니다. " +
        "아이폰에서 앱을 다시 켜도 그대로이고, 설정에서 시간대를 서울로 바꿔도 달라지지 않았습니다. " +
        "밤 열한 시 이후에 녹음한 메모에서 특히 자주 보입니다. 목록 화면의 날짜는 맞게 나옵니다.",
      tokens: "요약 화면 날짜 하루 밀리 보이 녹음 메모 요약 카드 날짜 실제 녹음 날 하루 앞서 아이폰 앱 켜 설정 시간대 서울 바꾸",
    });
  });

  test("'날짜가'처럼 조사가 붙은 공백 분리 질의도 형태소로 색인된 티켓을 keyword 갈래에서 찾는다", async () => {
    const rs = await searchSimilarTickets(db, pid, "날짜가", undefined, 5, nullClient);
    expect(idsOf(rs)).toContain(ids.indexedDate);
    expect(rs.find((r) => r.id === ids.indexedDate)?.matchedBy).toContain("keyword");
  });

  test("본문을 다르게 쓴 중복 티켓도 중복 확인 사전 후보 질의(제목+본문 앞 1,000자)로 trigram 갈래에서 찾는다", async () => {
    const title = "요약 화면 날짜가 하루 밀려 보여요";
    const body =
      "갤럭시에서 저녁 늦게 남긴 음성 기록을 정리해 주면, 정리된 글 맨 위 날짜 표시가 하루 이르게 나옵니다. " +
      "다시 설치해 봐도 똑같고 다른 기록들은 문제없어 보입니다. 혹시 서버 시간 기준이 다른 건 아닌지 확인 부탁드립니다. " +
      "급하진 않지만 매일 쓰는 기능이라 불편합니다.";
    // lib/review/pipeline.ts findPreCandidates와 같은 질의 모양(pipeline-cards 테스트가 이 모양을 고정한다)
    const q = `${title}\n${body}`.slice(0, 1000);
    const rs = await searchSimilarTickets(db, pid, q, undefined, 5, nullClient);
    expect(idsOf(rs)).toContain(ids.dupOrigin);
    expect(rs.find((r) => r.id === ids.dupOrigin)?.matchedBy).toContain("trigram");
  });
});

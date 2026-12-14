import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { groupMembers, groups } from "@/lib/db/schema";
import { NO_RECOMMENDATION, normalizeRecommendation, RecommendResult, recommendSystem } from "@/lib/agents/recommend";
import { toTarget } from "@/lib/tickets/target-label";
import { NO_TARGET } from "@/lib/tickets/targets";

const ctx = { ticketIds: new Map(), commitShas: new Set<string>(), prNumbers: new Set<number>(), docIds: new Set<string>() };

describe("담당 추천 정규화", () => {
  let db: Db;
  let close: () => Promise<void>;
  let projectId: string, g1: string, inG1: string, notInG1: string;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    const auth = createAuth(db);
    const lead = await signUp(auth, "l@x.com", "리드");
    const d1 = await signUp(auth, "d1@x.com", "개발1");
    const d2 = await signUp(auth, "d2@x.com", "개발2");
    const p = await makeProject(db, auth, "rec", lead.id);
    projectId = p.project.id;
    await addMember(auth, p.orgId, d1.id, "developer");
    await addMember(auth, p.orgId, d2.id, "developer");
    const [g] = await db.insert(groups).values({ projectId, name: "백엔드" }).returning();
    g1 = g.id;
    inG1 = d1.id;
    notInG1 = d2.id;
    await db.insert(groupMembers).values({ groupId: g1, userId: inG1 });
  });
  afterAll(async () => close());

  const norm = (groupId: string | null, userId: string | null, reason = "API 범위") =>
    normalizeRecommendation(db, projectId, RecommendResult.parse({ groupId, userId, reason, evidence: [] }), ctx, "self");

  test("그룹만 추천하면 그대로", async () => expect((await norm(g1, null)).target).toEqual({ groupId: g1, userId: null }));
  test("그룹 + 그 그룹원이면 둘 다", async () => expect((await norm(g1, inG1)).target).toEqual({ groupId: g1, userId: inG1 }));
  test("그룹 + 그룹원이 아닌 사람이면 사람만 빼고 그룹은 살린다", async () =>
    expect((await norm(g1, notInG1)).target).toEqual({ groupId: g1, userId: null }));
  test("그룹 + 존재하지 않는 사람 id(이름 등)여도 그룹은 살린다", async () =>
    expect((await norm(g1, "개발2")).target).toEqual({ groupId: g1, userId: null }));
  test("그룹 없이 없는 사람만 추천하면 추천 없음", async () => expect(await norm(null, "개발2")).toEqual(NO_RECOMMENDATION));
  test("그룹 id가 틀리면 사람이 맞아도 추천 없음", async () =>
    expect(await norm("00000000-0000-4000-8000-000000000000", inG1)).toEqual(NO_RECOMMENDATION));
  test("둘 다 null이면 추천 없음", async () => expect(await norm(null, null)).toEqual(NO_RECOMMENDATION));
  test("이유가 비면 추천 없음", async () => expect(await norm(g1, null, "  ")).toEqual(NO_RECOMMENDATION));
});

describe("toTarget: 저장된 옛 모양도 읽는다", () => {
  test("옛 사람 대상", () => expect(toTarget({ kind: "user", userId: "u" })).toEqual({ groupId: null, userId: "u" }));
  test("옛 그룹 대상", () => expect(toTarget({ kind: "group", groupId: "g" })).toEqual({ groupId: "g", userId: null }));
  test("null·이상한 값은 빈 대상", () => {
    expect(toTarget(null)).toEqual(NO_TARGET);
    expect(toTarget("x")).toEqual(NO_TARGET);
  });
  test("새 모양은 그대로", () => expect(toTarget({ groupId: "g", userId: "u" })).toEqual({ groupId: "g", userId: "u" }));
});

describe("추천 지시", () => {
  test("증상이 보이는 화면이 아니라 고쳐야 할 곳(원인)으로 고르게 한다", () => {
    const sys = recommendSystem("지시");
    expect(sys).toContain("고쳐야 할 곳");
    expect(sys).toContain("증상이 보이는 화면");
    expect(sys).toContain("저장·조회·계산");
    expect(sys).toContain("members의 userId");
  });
});

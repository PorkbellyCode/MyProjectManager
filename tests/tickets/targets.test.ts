import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { groupMembers, groups, member } from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { InvalidTargetError, NO_TARGET, validateTarget } from "@/lib/tickets/targets";

let db: Db;
let close: () => Promise<void>;
let auth: ReturnType<typeof createAuth>;
let p1: { id: string }, p2: { id: string };
let orgId: string;
let lead: { id: string }, dev: { id: string }, req: { id: string }, gone: { id: string }, other: { id: string };
let g1: { id: string }, g2: { id: string };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  auth = createAuth(db);
  lead = await signUp(auth, "l@example.com", "리드");
  dev = await signUp(auth, "d@example.com", "개발자");
  req = await signUp(auth, "r@example.com", "요청자");
  gone = await signUp(auth, "g@example.com", "빠진사람");
  other = await signUp(auth, "o@example.com", "다른프로젝트");
  const a = await makeProject(db, auth, "proj-a", lead.id);
  p1 = a.project;
  orgId = a.orgId;
  await auth.api.addMember({ body: { organizationId: orgId, userId: dev.id, role: "developer" } });
  await auth.api.addMember({ body: { organizationId: orgId, userId: req.id, role: "requester" } });
  await auth.api.addMember({ body: { organizationId: orgId, userId: gone.id, role: "developer" } });
  const b = await makeProject(db, auth, "proj-b", other.id);
  p2 = b.project;
  [g1] = await db.insert(groups).values({ projectId: p1.id, name: "백엔드" }).returning();
  [g2] = await db.insert(groups).values({ projectId: p2.id, name: "남의그룹" }).returning();
  await db.insert(groupMembers).values({ groupId: g1.id, userId: dev.id });
});
afterAll(async () => close());

describe("validateTarget", () => {
  test("둘 다 비움(미배정)은 그대로", async () => {
    expect(await validateTarget(db, p1.id, NO_TARGET)).toEqual(NO_TARGET);
  });
  test("그룹 + 그 그룹원은 통과", async () => {
    const t = { groupId: g1.id, userId: dev.id };
    expect(await validateTarget(db, p1.id, t)).toEqual(t);
  });
  test("그룹 + 그 그룹원이 아닌 사람 → InvalidTargetError", async () => {
    await expect(validateTarget(db, p1.id, { groupId: g1.id, userId: lead.id })).rejects.toBeInstanceOf(InvalidTargetError);
  });
  test("프로젝트 멤버(리드/개발자)와 자기 프로젝트 그룹은 통과", async () => {
    const u = { groupId: null, userId: dev.id };
    expect(await validateTarget(db, p1.id, u)).toEqual(u);
    const l = { groupId: null, userId: lead.id };
    expect(await validateTarget(db, p1.id, l)).toEqual(l);
    const g = { groupId: g1.id, userId: null };
    expect(await validateTarget(db, p1.id, g)).toEqual(g);
  });
  test("프로젝트에서 빠진 사람/다른 프로젝트 사람·그룹/없는 그룹 → InvalidTargetError", async () => {
    await db.delete(member).where(and(eq(member.organizationId, orgId), eq(member.userId, gone.id)));
    const bad = [
      { groupId: null, userId: gone.id },
      { groupId: null, userId: other.id },
      { groupId: null, userId: "no-such-user" },
      { groupId: g2.id, userId: null },
      { groupId: "00000000-0000-0000-0000-000000000000", userId: null },
    ];
    for (const target of bad) {
      await expect(validateTarget(db, p1.id, target)).rejects.toThrow("대상이 이 프로젝트에 없어요");
      await expect(validateTarget(db, p1.id, target)).rejects.toBeInstanceOf(InvalidTargetError);
    }
  });
  test("요청자 역할 사람은 대상이 될 수 없다", async () => {
    await expect(validateTarget(db, p1.id, { groupId: null, userId: req.id })).rejects.toBeInstanceOf(
      InvalidTargetError,
    );
  });
  test("그룹이 삭제되면 거부", async () => {
    const [g] = await db.insert(groups).values({ projectId: p1.id, name: "임시" }).returning();
    await db.delete(groups).where(eq(groups.id, g.id));
    await expect(validateTarget(db, p1.id, { groupId: g.id, userId: null })).rejects.toBeInstanceOf(
      InvalidTargetError,
    );
  });
});

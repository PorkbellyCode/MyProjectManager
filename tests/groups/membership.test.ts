import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { groupMembers } from "@/lib/db/schema";
import { setGroupMembers, setGroupMembership, upsertGroup } from "@/lib/groups/service";
import { getProjectPermissions, setPermission } from "@/lib/permissions";
import { InvalidTargetError } from "@/lib/tickets/targets";

let db: Db;
let close: () => Promise<void>;
let projectId: string;
let otherProjectId: string;
let lead: { id: string }, dev: { id: string }, dev2: { id: string }, req: { id: string }, outsider: { id: string };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  lead = await signUp(auth, "lead@example.com", "리드");
  dev = await signUp(auth, "dev@example.com", "개발자");
  dev2 = await signUp(auth, "dev2@example.com", "개발자2");
  req = await signUp(auth, "req@example.com", "요청자");
  outsider = await signUp(auth, "out@example.com", "외부인");
  const made = await makeProject(db, auth, "gm", lead.id);
  projectId = made.project.id;
  await addMember(auth, made.orgId, dev.id, "developer");
  await addMember(auth, made.orgId, dev2.id, "developer");
  await addMember(auth, made.orgId, req.id, "requester");
  const other = await makeProject(db, auth, "gm-other", lead.id);
  otherProjectId = other.project.id;
});
afterAll(async () => close());

const membersOf = async (groupId: string) =>
  (await db.select({ userId: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, groupId))).map((r) => r.userId).sort();

describe("setGroupMembership: 멤버 한 명의 그룹 소속만 바꾼다", () => {
  test("넣고 빼도 다른 그룹원은 그대로이고, 같은 요청을 두 번 해도 같다", async () => {
    const g = await upsertGroup(db, { projectId, name: "프론트", scopeDescription: "", repoTags: [] });
    await setGroupMembers(db, g.id, [dev2.id]);
    await setGroupMembership(db, g.id, dev.id, true);
    await setGroupMembership(db, g.id, dev.id, true);
    expect(await membersOf(g.id)).toEqual([dev.id, dev2.id].sort());
    await setGroupMembership(db, g.id, dev.id, false);
    await setGroupMembership(db, g.id, dev.id, false);
    expect(await membersOf(g.id)).toEqual([dev2.id]);
  });

  test("리드도 그룹원이 될 수 있다", async () => {
    const g = await upsertGroup(db, { projectId, name: "리드팀", scopeDescription: "", repoTags: [] });
    await setGroupMembership(db, g.id, lead.id, true);
    expect(await membersOf(g.id)).toEqual([lead.id]);
  });

  test("요청자·비멤버는 넣을 수 없다(지금 규칙 그대로)", async () => {
    const g = await upsertGroup(db, { projectId, name: "백엔드", scopeDescription: "", repoTags: [] });
    await expect(setGroupMembership(db, g.id, req.id, true)).rejects.toBeInstanceOf(InvalidTargetError);
    await expect(setGroupMembership(db, g.id, outsider.id, true)).rejects.toBeInstanceOf(InvalidTargetError);
    expect(await membersOf(g.id)).toEqual([]);
  });

  test("없는 그룹은 거부", async () => {
    await expect(setGroupMembership(db, "00000000-0000-0000-0000-000000000000", dev.id, true)).rejects.toBeInstanceOf(InvalidTargetError);
  });

  test("다른 프로젝트 그룹에는 이 프로젝트 멤버를 넣을 수 없다", async () => {
    const g = await upsertGroup(db, { projectId: otherProjectId, name: "남의팀", scopeDescription: "", repoTags: [] });
    await expect(setGroupMembership(db, g.id, dev.id, true)).rejects.toBeInstanceOf(InvalidTargetError);
  });
});

describe("getProjectPermissions: 멤버별 권한 목록", () => {
  test("받은 권한만, 정해진 순서로", async () => {
    await setPermission(db, { projectId, targetUserId: dev.id, permission: "members.manage", on: true, actorId: lead.id });
    await setPermission(db, { projectId, targetUserId: dev.id, permission: "agents.manage", on: true, actorId: lead.id });
    await setPermission(db, { projectId, targetUserId: req.id, permission: "domain.edit", on: true, actorId: lead.id });
    const map = await getProjectPermissions(db, projectId);
    expect(map[dev.id]).toEqual(["agents.manage", "members.manage"]);
    expect(map[req.id]).toEqual(["domain.edit"]);
    expect(map[dev2.id]).toBeUndefined();
    expect(await getProjectPermissions(db, otherProjectId)).toEqual({});
  });
});

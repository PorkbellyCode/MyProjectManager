import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "./helpers/db";
import { addMember, makeProject, signUp } from "./helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { memberPermissionEvents, memberPermissions } from "@/lib/db/schema";
import { ForbiddenError } from "@/lib/access";
import { can, getPermissions, PERMISSIONS, PERMISSION_LABEL, requirePermission, setPermission } from "@/lib/permissions";
import { changeMemberRole, ProjectRuleError, removeMember } from "@/lib/projects/service";

let db: Db;
let close: () => Promise<void>;
let auth: ReturnType<typeof createAuth>;
let project: { id: string };
let orgId: string;
let lead: { id: string }, dev: { id: string }, dev2: { id: string }, outsider: { id: string };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  auth = createAuth(db);
  lead = await signUp(auth, "lead@example.com", "리드");
  dev = await signUp(auth, "dev@example.com", "개발자");
  dev2 = await signUp(auth, "dev2@example.com", "개발자2");
  outsider = await signUp(auth, "out@example.com", "외부인");
  const made = await makeProject(db, auth, "perm", lead.id);
  project = made.project;
  orgId = made.orgId;
  await addMember(auth, orgId, dev.id, "developer");
  await addMember(auth, orgId, dev2.id, "developer");
});
afterAll(async () => close());

const set = (targetUserId: string, permission: (typeof PERMISSIONS)[number], on: boolean, actorId = lead.id) =>
  setPermission(db, { projectId: project.id, targetUserId, permission, on, actorId });

describe("permissions", () => {
  test("권한 키와 라벨", () => {
    expect([...PERMISSIONS]).toEqual(["agents.manage", "domain.edit", "members.manage", "tickets.triage"]);
    expect(PERMISSION_LABEL["tickets.triage"]).toBe("티켓 분류");
  });

  test("리드는 can 전부 true, 개발자 기본 false", async () => {
    for (const p of PERMISSIONS) {
      expect(can({ role: "lead", permissions: new Set() }, p)).toBe(true);
      expect(can({ role: "developer", permissions: new Set() }, p)).toBe(false);
    }
    expect((await getPermissions(db, project.id, dev.id)).size).toBe(0);
  });

  test("grant 후 true, revoke 후 false, 기록 행은 바뀔 때만", async () => {
    await set(dev.id, "domain.edit", true);
    await set(dev.id, "domain.edit", true); // 변화 없음
    expect((await getPermissions(db, project.id, dev.id)).has("domain.edit")).toBe(true);
    const r = await requirePermission(db, project.id, dev.id, "domain.edit");
    expect(r.role).toBe("developer");
    expect(can(r, "domain.edit")).toBe(true);
    await set(dev.id, "domain.edit", false);
    await set(dev.id, "domain.edit", false); // 변화 없음
    expect((await getPermissions(db, project.id, dev.id)).has("domain.edit")).toBe(false);
    await expect(requirePermission(db, project.id, dev.id, "domain.edit")).rejects.toBeInstanceOf(ForbiddenError);
    const ev = await db
      .select()
      .from(memberPermissionEvents)
      .where(and(eq(memberPermissionEvents.projectId, project.id), eq(memberPermissionEvents.userId, dev.id)));
    expect(ev.map((e) => e.action).sort()).toEqual(["grant", "revoke"]);
    expect(ev.every((e) => e.actorId === lead.id && e.permission === "domain.edit" && e.at instanceof Date)).toBe(true);
  });

  test("리드는 requirePermission 통과, 비멤버는 404", async () => {
    await expect(requirePermission(db, project.id, lead.id, "agents.manage")).resolves.toMatchObject({ role: "lead" });
    await expect(requirePermission(db, project.id, outsider.id, "agents.manage")).rejects.toThrow(
      /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/,
    );
  });

  test("비리드는 setPermission 불가(자기 자신 포함, members.manage 보유자도)", async () => {
    await expect(set(dev2.id, "domain.edit", true, dev.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(set(dev.id, "agents.manage", true, dev.id)).rejects.toBeInstanceOf(ForbiddenError);
    await set(dev.id, "members.manage", true);
    await expect(set(dev.id, "agents.manage", true, dev.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(set(dev2.id, "agents.manage", true, dev.id)).rejects.toBeInstanceOf(ForbiddenError);
    await set(dev.id, "members.manage", false);
    expect((await getPermissions(db, project.id, dev2.id)).size).toBe(0);
  });

  test("리드 대상은 거부, 비멤버 대상도 거부", async () => {
    await expect(set(lead.id, "domain.edit", true)).rejects.toThrow("리드는 이미 모든 권한이 있어요.");
    await expect(set(lead.id, "domain.edit", true)).rejects.toBeInstanceOf(ProjectRuleError);
    await expect(set(outsider.id, "domain.edit", true)).rejects.toBeInstanceOf(ProjectRuleError);
  });

  test("멤버 제외 시 권한 행 삭제, 재초대해도 되살아나지 않는다", async () => {
    await set(dev2.id, "agents.manage", true);
    await removeMember(db, { projectId: project.id, userId: dev2.id });
    const rows = await db.select().from(memberPermissions).where(eq(memberPermissions.userId, dev2.id));
    expect(rows).toHaveLength(0);
    await addMember(auth, orgId, dev2.id, "developer");
    expect((await getPermissions(db, project.id, dev2.id)).size).toBe(0);
  });

  test("리드→개발자 강등 시 따로 받은 권한만 남는다", async () => {
    const promoted = await signUp(auth, "p@example.com", "승급");
    await addMember(auth, orgId, promoted.id, "developer");
    await set(promoted.id, "tickets.triage", true);
    await changeMemberRole(db, { projectId: project.id, userId: promoted.id, role: "lead" });
    const asLead = await requirePermission(db, project.id, promoted.id, "agents.manage");
    expect(asLead.role).toBe("lead");
    await changeMemberRole(db, { projectId: project.id, userId: promoted.id, role: "developer" });
    expect([...(await getPermissions(db, project.id, promoted.id))]).toEqual(["tickets.triage"]);
    await expect(requirePermission(db, project.id, promoted.id, "agents.manage")).rejects.toBeInstanceOf(ForbiddenError);
    await requirePermission(db, project.id, promoted.id, "tickets.triage");
  });
});

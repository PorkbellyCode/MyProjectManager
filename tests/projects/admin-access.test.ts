import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { ForbiddenError } from "@/lib/access";
import { PERMISSIONS, setPermission, type Permission } from "@/lib/permissions";
import { cancelInvitation, inviteMember } from "@/lib/projects/service";
import { getAdminInvitations } from "@/lib/projects/admin";
import { ADMIN_ACTION_NEED, ADMIN_SECTION_NEED, assertCanInviteRole, getAdminAccess, requireAdminAccess } from "@/lib/projects/admin-access";

let db: Db;
let close: () => Promise<void>;
let projectId: string;
let lead: { id: string }, dev: { id: string }, req: { id: string }, outsider: { id: string };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  lead = await signUp(auth, "lead@example.com", "리드");
  dev = await signUp(auth, "dev@example.com", "개발자");
  req = await signUp(auth, "req@example.com", "요청자");
  outsider = await signUp(auth, "out@example.com", "외부인");
  const made = await makeProject(db, auth, "adm", lead.id);
  projectId = made.project.id;
  await addMember(auth, made.orgId, dev.id, "developer");
  await addMember(auth, made.orgId, req.id, "requester");
});
afterAll(async () => close());

const grant = (userId: string, p: Permission, on = true) =>
  setPermission(db, { projectId, targetUserId: userId, permission: p, on, actorId: lead.id });
const allowed = async (userId: string, need: Permission | "lead") => {
  try {
    await requireAdminAccess(db, projectId, userId, need);
    return true;
  } catch (e) {
    if (e instanceof ForbiddenError) return false;
    throw e;
  }
};

describe("관리자 액션별 필요 권한(고정 표)", () => {
  test("표 내용", () => {
    expect(ADMIN_ACTION_NEED).toMatchObject({
      upsertDomainDoc: "domain.edit",
      deleteDomainDoc: "domain.edit",
      saveAgentProfile: "agents.manage",
      inviteMember: "members.manage",
      cancelInvitation: "members.manage",
      createGroup: "members.manage",
      updateGroup: "members.manage",
      deleteGroup: "members.manage",
      setGroupMembers: "members.manage",
      setGroupMembership: "members.manage",
      changeMemberRole: "lead",
      setPermission: "lead",
      removeMember: "lead",
      setDefaultProvider: "lead",
      setAccentDefault: "lead",
      setRepoAccess: "lead",
      saveAiKey: "lead",
      deleteAiKey: "lead",
      reanalyzeRepo: "lead",
      updateOverviewTags: "lead",
    });
    expect(ADMIN_SECTION_NEED).toEqual({ domain: "domain.edit", agents: "agents.manage", members: "members.manage", settings: "lead" });
  });

  test("리드는 모든 액션 허용, 권한 없는 개발자·요청자는 모두 거부, 비멤버는 404", async () => {
    for (const need of new Set(Object.values(ADMIN_ACTION_NEED))) {
      expect(await allowed(lead.id, need), `lead ${need}`).toBe(true);
      expect(await allowed(dev.id, need), `dev ${need}`).toBe(false);
      expect(await allowed(req.id, need), `req ${need}`).toBe(false);
    }
    await expect(requireAdminAccess(db, projectId, outsider.id, "domain.edit")).rejects.toThrow();
    await expect(requireAdminAccess(db, projectId, outsider.id, "domain.edit")).rejects.not.toBeInstanceOf(ForbiddenError);
  });

  test("권한 하나는 그 권한 액션만 허용하고 리드 전용은 거부(Focus 2)", async () => {
    for (const p of PERMISSIONS) {
      await grant(dev.id, p);
      for (const [action, need] of Object.entries(ADMIN_ACTION_NEED)) {
        expect(await allowed(dev.id, need), `${p} → ${action}`).toBe(need === p);
      }
      await grant(dev.id, p, false);
    }
  });

  test("요청자도 권한을 받으면 그 액션만 허용", async () => {
    await grant(req.id, "domain.edit");
    expect(await allowed(req.id, "domain.edit")).toBe(true);
    expect(await allowed(req.id, "lead")).toBe(false);
    await grant(req.id, "domain.edit", false);
  });

  test("권한을 회수하면 같은 액션이 바로 거부된다(Focus 1)", async () => {
    await grant(dev.id, "members.manage");
    expect(await allowed(dev.id, "members.manage")).toBe(true);
    await grant(dev.id, "members.manage", false);
    expect(await allowed(dev.id, "members.manage")).toBe(false);
  });
});

describe("getAdminAccess", () => {
  test("리드는 4개 섹션, 권한 없는 개발자는 진입 불가, 비멤버 null", async () => {
    expect((await getAdminAccess(db, projectId, lead.id))?.sections).toEqual(["domain", "agents", "members", "settings"]);
    expect((await getAdminAccess(db, projectId, dev.id))?.sections).toEqual([]);
    expect(await getAdminAccess(db, projectId, outsider.id)).toBeNull();
  });
  test("가진 권한의 섹션만(설정은 리드만)", async () => {
    await grant(dev.id, "agents.manage");
    await grant(dev.id, "members.manage");
    const a = await getAdminAccess(db, projectId, dev.id);
    expect(a?.sections).toEqual(["agents", "members"]);
    expect(a?.isLead).toBe(false);
    await grant(dev.id, "agents.manage", false);
    await grant(dev.id, "members.manage", false);
    // tickets.triage만으로는 관리자 화면 섹션이 없다
    await grant(dev.id, "tickets.triage");
    expect((await getAdminAccess(db, projectId, dev.id))?.sections).toEqual([]);
    await grant(dev.id, "tickets.triage", false);
  });
});

describe("리드 초대", () => {
  test("멤버·그룹 관리 권한자는 리드로 초대할 수 없다(권한 상승 방지)", () => {
    expect(() => assertCanInviteRole("developer", "lead")).toThrow(ForbiddenError);
    expect(() => assertCanInviteRole("developer", "developer")).not.toThrow();
    expect(() => assertCanInviteRole("lead", "lead")).not.toThrow();
  });
});

describe("리드 역할 초대는 리드만 보고·취소·덮어쓴다", () => {
  const inv = (email: string, role: "lead" | "developer" | "requester", by: { id: string }, actorRole: "lead" | "developer") =>
    inviteMember(db, { projectId, email, role, inviterId: by.id, actorRole });

  test("권한자는 리드 초대를 만들 수 없다", async () => {
    await expect(inv("x@example.com", "lead", dev, "developer")).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("권한자는 목록에서 리드 초대를 못 보고, 취소·덮어쓰기는 거부, 리드는 모두 가능", async () => {
    const lead1 = await inv("boss@example.com", "lead", lead, "lead");
    await inv("plain@example.com", "developer", dev, "developer");

    const asDev = await getAdminInvitations(db, projectId, "developer");
    expect(asDev.map((i) => i.email)).toEqual(["plain@example.com"]);
    const asLead = await getAdminInvitations(db, projectId, "lead");
    expect(asLead.map((i) => i.email).sort()).toEqual(["boss@example.com", "plain@example.com"]);

    await expect(cancelInvitation(db, projectId, lead1.invitationId, "developer")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(inv("boss@example.com", "requester", dev, "developer")).rejects.toBeInstanceOf(ForbiddenError);
    // 거부된 뒤에도 그대로 리드 초대
    expect((await getAdminInvitations(db, projectId, "lead")).find((i) => i.email === "boss@example.com")?.role).toBe("lead");

    await cancelInvitation(db, projectId, lead1.invitationId, "lead");
    expect((await getAdminInvitations(db, projectId, "lead")).map((i) => i.email)).toEqual(["plain@example.com"]);
  });
});

"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { groups, repoSnapshots } from "@/lib/db/schema";
import { getSessionUser } from "@/lib/auth";
import { ForbiddenError, getMembership } from "@/lib/access";
import { ADMIN_ACTION_NEED, assertCanInviteRole, requireAdminAccess, type AdminNeed } from "@/lib/projects/admin-access";
import { AgentProfileRuleError, updateAgentProfile } from "@/lib/agents/update-profile";
import { updateOverviewTags } from "@/lib/agents/repo-analyst";
import { deleteGroup, setGroupMembership, updateGroup, upsertGroup } from "@/lib/groups/service";
import { setPermission } from "@/lib/permissions";
import { InvalidTargetError } from "@/lib/tickets/targets";
import type { MemberRole } from "@/lib/auth-roles";
import { isUuid } from "@/lib/tickets/detail";
import { reindexProject } from "@/lib/search/index-ticket";
import { kickJobs } from "@/lib/jobs/queue";
import { AiKeyRuleError, deleteAiKey, saveAiKey, type AiKeySummary } from "@/lib/ai/keys";
import {
  cancelInvitation,
  changeMemberRole,
  deleteDomainDoc,
  enqueueInitialAnalysisIfReady,
  inviteMember,
  ProjectRuleError,
  removeMember,
  requestReanalysis,
  setAccentDefault,
  setDefaultProvider,
  setRepoAccess,
  upsertDomainDoc,
} from "@/lib/projects/service";
import {
  cancelInviteSchema,
  changeRoleSchema,
  createGroupSchema,
  deleteAiKeySchema,
  deleteDocSchema,
  deleteGroupSchema,
  inviteSchema,
  removeMemberSchema,
  repoAccessSchema,
  saveAiKeySchema,
  saveProfileSchema,
  setAccentSchema,
  setGroupMembershipSchema,
  setPermissionSchema,
  setProviderSchema,
  updateGroupSchema,
  updateTagsSchema,
  upsertDocSchema,
  type ActionResult,
  type DataResult,
} from "./schemas";

/**
 * 관리자 서버 액션. 모두 세션 → 멤버십 → 액션별 필요 권한(ADMIN_ACTION_NEED: 권한 하나 또는 리드)을 거치고, 입력은 zod로 검사한다.
 * 비멤버는 not_found(404와 같게), 권한이 없으면 forbidden.
 */

class InputError extends Error {}

function fail(err: unknown): ActionResult & { ok: false } {
  if (err instanceof ForbiddenError) return { ok: false, code: "forbidden", error: err.message };
  if (err instanceof NotMember) return { ok: false, code: "not_found", error: "프로젝트를 찾을 수 없어요." };
  if (err instanceof ProjectRuleError || err instanceof AiKeyRuleError || err instanceof AgentProfileRuleError || err instanceof InvalidTargetError || err instanceof InputError) {
    return { ok: false, code: "invalid", error: err.message };
  }
  if ((err as { code?: string; cause?: { code?: string } })?.code === "23505") {
    return { ok: false, code: "invalid", error: "같은 이름이 이미 있어요." };
  }
  console.error("[admin/actions]", err);
  return { ok: false, code: "error", error: "처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요." };
}

class NotMember extends Error {}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new InputError(r.error.issues[0]?.message ?? "입력 값이 올바르지 않아요.");
  return r.data;
}

type Actor = { userId: string; role: MemberRole };

/** 세션 → 멤버십 → 필요한 권한(또는 리드)을 매번 DB에서 다시 확인한다. */
async function actorFor(projectId: string, need: AdminNeed): Promise<Actor> {
  const u = await getSessionUser();
  if (!u) throw new ForbiddenError("로그인이 필요해요.");
  if (!isUuid(projectId) || !(await getMembership(db, projectId, u.id))) throw new NotMember();
  const access = await requireAdminAccess(db, projectId, u.id, need);
  return { userId: u.id, role: access.role };
}

async function run(projectId: string, need: AdminNeed, fn: (actor: Actor) => Promise<unknown>): Promise<ActionResult> {
  try {
    await fn(await actorFor(projectId, need));
  } catch (e) {
    return fail(e);
  }
  refresh();
  return { ok: true };
}

async function groupIn(projectId: string, groupId: string) {
  const [g] = await db.select({ id: groups.id, projectId: groups.projectId }).from(groups).where(eq(groups.id, groupId));
  if (!g || g.projectId !== projectId) throw new InvalidTargetError("그룹을 찾을 수 없어요");
}

// ---------- 멤버·초대 ----------
export async function inviteMemberAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.inviteMember, async (lead) => {
    const d = parse(inviteSchema, input);
    assertCanInviteRole(lead.role, d.role);
    await inviteMember(db, { projectId, email: d.email, role: d.role, inviterId: lead.userId, actorRole: lead.role });
  });
}

export async function cancelInvitationAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.cancelInvitation, async (actor) => {
    await cancelInvitation(db, projectId, parse(cancelInviteSchema, input).invitationId, actor.role);
  });
}

export async function changeMemberRoleAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.changeMemberRole, async (lead) => {
    const d = parse(changeRoleSchema, input);
    if (d.userId === lead.userId) throw new InputError("내 역할은 다른 리드가 바꿀 수 있어요.");
    await changeMemberRole(db, { projectId, userId: d.userId, role: d.role, actorId: lead.userId });
  });
}

export async function removeMemberAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.removeMember, async (lead) => {
    const userId = parse(removeMemberSchema, input).userId;
    if (userId === lead.userId) throw new InputError("나를 프로젝트에서 제외할 수는 없어요.");
    await removeMember(db, { projectId, userId });
  });
}

/** 멤버 권한 켜고 끄기. 리드만, 내 권한은 못 바꾼다(서비스도 리드·요청자 분류 권한을 다시 막는다). */
export async function setPermissionAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.setPermission, async (lead) => {
    const d = parse(setPermissionSchema, input);
    if (d.userId === lead.userId) throw new InputError("내 권한은 바꿀 수 없어요.");
    await setPermission(db, { projectId, targetUserId: d.userId, permission: d.permission, on: d.on, actorId: lead.userId });
  });
}

// ---------- 그룹 ----------
export async function createGroupAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.createGroup, async () => {
    const d = parse(createGroupSchema, input);
    await upsertGroup(db, { projectId, name: d.name, scopeDescription: d.scopeDescription, repoTags: d.repoTags });
  });
}

export async function updateGroupAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.updateGroup, async () => {
    const d = parse(updateGroupSchema, input);
    await groupIn(projectId, d.groupId);
    await updateGroup(db, { projectId, groupId: d.groupId, name: d.name, scopeDescription: d.scopeDescription, repoTags: d.repoTags });
  });
}

export async function deleteGroupAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.deleteGroup, async (lead) => {
    const d = parse(deleteGroupSchema, input);
    await groupIn(projectId, d.groupId);
    await deleteGroup(db, d.groupId, lead.userId);
  });
}

/** 멤버 한 명의 그룹 소속 하나를 바꾼다. 그룹은 이 프로젝트의 것이어야 하고, 요청자·비멤버는 서비스가 거부한다. */
export async function setGroupMembershipAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.setGroupMembership, async () => {
    const d = parse(setGroupMembershipSchema, input);
    await groupIn(projectId, d.groupId);
    try {
      await setGroupMembership(db, d.groupId, d.userId, d.on);
    } catch (e) {
      if (e instanceof InvalidTargetError) throw new InputError("요청자나 프로젝트 밖의 사람은 그룹에 넣을 수 없어요.");
      throw e;
    }
  });
}

// ---------- 설정 ----------
export async function setDefaultProviderAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.setDefaultProvider, async () => {
    await setDefaultProvider(db, projectId, parse(setProviderSchema, input).provider);
  });
}

export async function setAccentDefaultAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.setAccentDefault, async () => {
    await setAccentDefault(db, projectId, parse(setAccentSchema, input).hex);
  });
}

/** 공개 여부와 토큰. 토큰은 저장만 하고 돌려주지 않는다(private+null이면 기존 토큰 유지). */
export async function setRepoAccessAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.setRepoAccess, async () => {
    await setRepoAccess(db, projectId, parse(repoAccessSchema, input));
  });
}

/** AI 키를 검증·암호화해 저장한다. 돌려주는 값에는 평문이 없다(제공자·끝 4자리·확인 시각). */
export async function saveAiKeyAction(projectId: string, input: unknown): Promise<DataResult<AiKeySummary>> {
  let summary: AiKeySummary;
  try {
    const lead = await actorFor(projectId, ADMIN_ACTION_NEED.saveAiKey);
    const d = parse(saveAiKeySchema, input);
    summary = await saveAiKey(db, { projectId, provider: d.provider, key: d.key, actorId: lead.userId });
  } catch (e) {
    return fail(e);
  }
  // 이 키로 레포 분석이 가능해졌고 아직 분석한 적이 없으면 첫 분석을 시작한다. 키 저장은 이미 끝났으므로 실패해도 결과를 바꾸지 않는다.
  try {
    if (await enqueueInitialAnalysisIfReady(db, projectId)) kickJobs();
  } catch {}
  refresh();
  return { ok: true, data: summary };
}

export async function deleteAiKeyAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.deleteAiKey, async () => {
    await deleteAiKey(db, projectId, parse(deleteAiKeySchema, input).provider);
  });
}

// ---------- 도메인 지식·에이전트 ----------
export async function upsertDomainDocAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.upsertDomainDoc, async (lead) => {
    const d = parse(upsertDocSchema, input);
    await upsertDomainDoc(db, { projectId, title: d.title, body: d.body, editorId: lead.userId });
  });
}

export async function deleteDomainDocAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.deleteDomainDoc, async () => {
    await deleteDomainDoc(db, projectId, parse(deleteDocSchema, input).docId);
  });
}

/** 지시사항·모델을 새 버전 1개로 저장한다. 도구·단계 수는 현재 값을 잇고, 바뀐 게 없으면 버전을 만들지 않는다. */
export async function saveAgentProfileAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.saveAgentProfile, async (lead) => {
    const d = parse(saveProfileSchema, input);
    await updateAgentProfile(db, { projectId, role: d.role, instructions: d.instructions, modelId: d.modelId, editorId: lead.userId });
  });
}

// ---------- 검색 ----------
/** 비슷한 티켓 검색 색인을 모두 다시 만든다(리드만). 큐에 넣은 티켓 수를 돌려준다. */
export async function reindexSearchAction(projectId: string): Promise<DataResult<{ queued: number; alreadyQueued: number }>> {
  let result: { queued: number; alreadyQueued: number };
  try {
    await actorFor(projectId, ADMIN_ACTION_NEED.reindexSearch);
    result = await reindexProject(db, projectId);
  } catch (e) {
    return fail(e);
  }
  kickJobs();
  refresh();
  return { ok: true, data: result };
}

// ---------- 레포 ----------
export async function reanalyzeRepoAction(projectId: string): Promise<ActionResult> {
  const res = await run(projectId, ADMIN_ACTION_NEED.reanalyzeRepo, async () => {
    await requestReanalysis(db, projectId);
  });
  if (res.ok) kickJobs();
  return res;
}

/** 모듈·화면·API 한 항목의 그룹 태그를 바꾼다. 스냅샷은 이 프로젝트의 것이어야 하고, 그룹은 서비스가 다시 검사한다. */
export async function updateOverviewTagsAction(projectId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ADMIN_ACTION_NEED.updateOverviewTags, async () => {
    const d = parse(updateTagsSchema, input);
    const [snap] = await db.select({ projectId: repoSnapshots.projectId }).from(repoSnapshots).where(eq(repoSnapshots.id, d.snapshotId));
    if (!snap || snap.projectId !== projectId) throw new InputError("분석 결과를 찾을 수 없어요.");
    try {
      await updateOverviewTags(db, d.snapshotId, { [d.kind]: { [d.path]: d.groupId } });
    } catch (e) {
      if (e instanceof Error && !(e instanceof ProjectRuleError)) throw new InputError(e.message);
      throw e;
    }
  });
}

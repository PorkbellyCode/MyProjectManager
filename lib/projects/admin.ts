import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  domainDocs,
  groupMembers,
  groups,
  invitation,
  jobs,
  member,
  projects,
  user,
  type AiProvider,
} from "@/lib/db/schema";
import { isMemberRole, type MemberRole } from "@/lib/auth-roles";
import { AGENT_ROLES, getActiveProfile, listProfileVersions, type AgentProfile, type AgentRole } from "@/lib/agents/profiles";
import { getLatestSnapshot, type RepoSnapshot } from "@/lib/agents/repo-analyst";

export type ProjectSummary = {
  id: string;
  name: string;
  repoUrl: string;
  isDemo: boolean;
  defaultProvider: AiProvider;
  accentDefault: string | null;
  hasGithubToken: boolean;
  repoVisibility: "public" | "private";
};

export async function getProjectSummary(db: Db, projectId: string): Promise<ProjectSummary | null> {
  const [p] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    repoUrl: p.repoUrl,
    isDemo: p.isDemo,
    defaultProvider: p.defaultProvider,
    accentDefault: p.accentDefault,
    hasGithubToken: !!p.githubTokenEnc,
    repoVisibility: p.repoVisibility,
  };
}

export type RepoPageData = {
  project: ProjectSummary;
  groups: { id: string; name: string }[];
  /** 가장 최근에 성공한 분석 */
  good: RepoSnapshot | null;
  /** 가장 최근 분석(성공이든 실패든) */
  latest: RepoSnapshot | null;
  /** 분석 작업이 대기·진행 중 */
  analyzing: boolean;
};

export async function getRepoPageData(db: Db, projectId: string): Promise<RepoPageData | null> {
  const project = await getProjectSummary(db, projectId);
  if (!project) return null;
  const [good, latest, gs, active] = await Promise.all([
    getLatestSnapshot(db, projectId, { status: "ok" }),
    getLatestSnapshot(db, projectId),
    db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.projectId, projectId)).orderBy(asc(groups.name)),
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.kind, "repo.analyze"), inArray(jobs.status, ["pending", "running"]), sql`${jobs.payload}->>'projectId' = ${projectId}`))
      .limit(1),
  ]);
  return { project, groups: gs, good, latest, analyzing: active.length > 0 };
}

export type AdminMember = { userId: string; name: string; email: string; role: MemberRole };
export type AdminInvitation = { id: string; email: string; role: MemberRole; expiresAt: Date };
export type AdminGroup = { id: string; name: string; scopeDescription: string; repoTags: string[]; memberIds: string[] };
/** 카드에 보이는 건 작성일(첫 버전)과 마지막 수정(첫 버전 뒤에 저장된 게 있을 때만)뿐이다. 버전 행 자체는 평가 비교용으로 DB에 남는다. */
export type AdminAgent = { role: AgentRole; active: AgentProfile; createdAt: Date; updated: { at: Date; editorName: string | null } | null };

export type AdminData = {
  project: ProjectSummary;
  members: AdminMember[];
  invitations: AdminInvitation[];
  groups: AdminGroup[];
  docs: { id: string; title: string; body: string; updatedAt: Date }[];
  agents: AdminAgent[];
};

async function orgOf(db: Db, projectId: string): Promise<string | null> {
  const [p] = await db.select({ organizationId: projects.organizationId }).from(projects).where(eq(projects.id, projectId));
  return p?.organizationId ?? null;
}

/** 멤버(가입 순). 관리자 '멤버·초대'와 '그룹'(그룹원 후보)이 쓴다. */
export async function getAdminMembers(db: Db, projectId: string): Promise<AdminMember[]> {
  const org = await orgOf(db, projectId);
  if (!org) return [];
  const rows = await db
    .select({ userId: user.id, name: user.name, email: user.email, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, org))
    .orderBy(asc(member.createdAt), asc(user.name));
  return rows.flatMap((m) => (isMemberRole(m.role) ? [{ ...m, role: m.role }] : []));
}

/** 대기 중이고 만료되지 않은 초대(최근 순). */
/** 리드 역할 초대(링크가 곧 리드 권한)는 리드에게만 돌려준다. */
export async function getAdminInvitations(db: Db, projectId: string, viewerRole: MemberRole): Promise<AdminInvitation[]> {
  const org = await orgOf(db, projectId);
  if (!org) return [];
  const rows = await db
    .select()
    .from(invitation)
    .where(and(eq(invitation.organizationId, org), eq(invitation.status, "pending")))
    .orderBy(desc(invitation.createdAt));
  return rows.flatMap((i) =>
    i.role && isMemberRole(i.role) && (viewerRole === "lead" || i.role !== "lead") && i.expiresAt.getTime() > Date.now() ? [{ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt }] : [],
  );
}

/** 그룹(이름순)과 그룹원 id. */
export async function getAdminGroups(db: Db, projectId: string): Promise<AdminGroup[]> {
  const [groupRows, gmRows] = await Promise.all([
    db.select().from(groups).where(eq(groups.projectId, projectId)).orderBy(asc(groups.name)),
    db
      .select({ groupId: groupMembers.groupId, userId: groupMembers.userId })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(eq(groups.projectId, projectId)),
  ]);
  return groupRows.map((g) => ({
    id: g.id,
    name: g.name,
    scopeDescription: g.scopeDescription,
    repoTags: g.repoTags,
    memberIds: gmRows.filter((r) => r.groupId === g.id).map((r) => r.userId),
  }));
}

export async function getAdminDocs(db: Db, projectId: string): Promise<AdminData["docs"]> {
  const rows = await db.select().from(domainDocs).where(eq(domainDocs.projectId, projectId)).orderBy(asc(domainDocs.title));
  return rows.map((d) => ({ id: d.id, title: d.title, body: d.body, updatedAt: d.updatedAt }));
}

/** 프로필이 없는 역할은 건너뛴다(빈 상태로 보인다). 화면을 그리며 만들지는 않는다. */
export async function getAdminAgents(db: Db, projectId: string): Promise<AdminAgent[]> {
  const list = await Promise.all(
    AGENT_ROLES.map(async (role): Promise<AdminAgent | null> => {
      const versions = await listProfileVersions(db, projectId, role);
      if (versions.length === 0) return null;
      const first = versions[versions.length - 1];
      const last = versions[0];
      return {
        role,
        active: await getActiveProfile(db, projectId, role),
        createdAt: first.createdAt,
        updated: versions.length > 1 ? { at: last.createdAt, editorName: last.editorName } : null,
      };
    }),
  );
  return list.filter((a): a is AdminAgent => a !== null);
}

/** 관리자 화면에 필요한 값 전부(섹션별 함수를 모은 것). 화면은 섹션마다 필요한 것만 부른다. 호출하는 쪽이 lead인지 확인한다. */
export async function getAdminData(db: Db, projectId: string): Promise<AdminData | null> {
  const project = await getProjectSummary(db, projectId);
  if (!project) return null;
  const [members, invitations, groupList, docs, agents] = await Promise.all([
    getAdminMembers(db, projectId),
    getAdminInvitations(db, projectId, "lead"),
    getAdminGroups(db, projectId),
    getAdminDocs(db, projectId),
    getAdminAgents(db, projectId),
  ]);
  return { project, members, invitations, groups: groupList, docs, agents };
}

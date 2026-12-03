import type { GroupOption, PersonOption, TargetOptions } from "./detail";
import type { Target } from "./targets";

/** 담당 그룹·담당자 표시 이름(서버·클라이언트 공용, DB 접근 없음). 비어 있으면 null. */
export function describeTarget(t: Target, options: TargetOptions): { group: string | null; person: string | null } {
  return {
    group: t.groupId ? (options.groups.find((g) => g.id === t.groupId)?.name ?? "삭제된 그룹") : null,
    person: t.userId ? (options.people.find((p) => p.id === t.userId)?.name ?? "프로젝트에 없는 사람") : null,
  };
}

/** 담당 그룹 목록: 담당자를 골랐으면 그 사람이 속한 그룹만, 아니면 전체. */
export const groupsOfUser = (options: TargetOptions, userId: string | null): GroupOption[] =>
  userId ? options.groups.filter((g) => g.memberIds.includes(userId)) : options.groups;

/** 담당자 목록: 그룹을 골랐으면 그 그룹원만, 아니면 전체(요청자 제외 목록 그대로). */
export const peopleInGroup = (options: TargetOptions, groupId: string | null): PersonOption[] => {
  const g = groupId ? options.groups.find((x) => x.id === groupId) : null;
  return g ? options.people.filter((p) => g.memberIds.includes(p.id)) : options.people;
};

/**
 * 담당자를 고른다. 이미 고른 그룹 안의 사람이면 그룹 유지, 아니면 그 사람의 소속 그룹이 하나일 때만 자동 선택하고
 * 여럿이거나 없으면 빈 값. 담당자를 비우면 그룹은 그대로.
 */
export function pickUser(options: TargetOptions, current: Target, userId: string | null): Target {
  if (!userId) return { groupId: current.groupId, userId: null };
  const mine = groupsOfUser(options, userId);
  if (current.groupId && mine.some((g) => g.id === current.groupId)) return { groupId: current.groupId, userId };
  return { groupId: mine.length === 1 ? mine[0].id : null, userId };
}

/** 담당 그룹을 고른다. 고른 담당자가 그 그룹원이 아니면 담당자를 비운다. 그룹을 지우면 담당자는 그대로. */
export function pickGroup(options: TargetOptions, current: Target, groupId: string | null): Target {
  if (!groupId || !current.userId) return { groupId, userId: current.userId };
  const g = options.groups.find((x) => x.id === groupId);
  return { groupId, userId: g?.memberIds.includes(current.userId) ? current.userId : null };
}

/**
 * 저장된 대상 값(JSON)을 지금 모양으로 읽는다. 옛 모양 `{kind:"user"|"group",…}`·null도 받는다(옛 추천 턴·이벤트).
 */
export function toTarget(x: unknown): Target {
  if (!x || typeof x !== "object") return { groupId: null, userId: null };
  const o = x as { kind?: unknown; userId?: unknown; groupId?: unknown };
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  if (o.kind === "user") return { groupId: null, userId: str(o.userId) };
  if (o.kind === "group") return { groupId: str(o.groupId), userId: null };
  return { groupId: str(o.groupId), userId: str(o.userId) };
}

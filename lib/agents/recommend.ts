import { z } from "zod";
import type { Db } from "@/lib/db";
import { validEvidence, type Evidence, type EvidenceCtx } from "@/lib/review/normalize";
import { InvalidTargetError, NO_TARGET, validateTarget, type Target } from "@/lib/tickets/targets";

export const RecommendResult = z.object({
  groupId: z.string().nullable().describe("추천 담당 그룹 id. 맞는 그룹이 분명하지 않으면 null"),
  userId: z.string().nullable().describe("추천 담당자 id. 처리할 사람이 분명할 때만, 그리고 groupId의 그룹원일 때만. 아니면 null"),
  reason: z.string().describe("추천 이유 한두 문장. 추천이 없으면 빈 문자열"),
  evidence: z.array(z.object({ ref: z.string(), note: z.string() })),
});
export type RecommendResult = z.infer<typeof RecommendResult>;

/** `ready` 턴과 비고에 저장하는 추천. target의 그룹·담당자가 모두 비면 추천이 없다. */
export type Recommendation = { target: Target; reason: string; evidence: Evidence[] };

export const NO_RECOMMENDATION: Recommendation = { target: NO_TARGET, reason: "", evidence: [] };

export const recommendSystem = (instructions: string) =>
  `${instructions}

# 이번 작업: 대상 추천
이 티켓을 처리할 담당 그룹(필요하면 담당자까지)을 추천합니다. getGroups로 그룹의 담당 범위와 레포 태그를 확인하고, searchTickets로 비슷했던 과거 티켓을 확인하세요.
- 추천은 미리 채워지는 값일 뿐이고, 결정은 요청자와 리드가 합니다. 부하나 점수로 자동 배정하지 않습니다.
- 기본은 groupId만 채웁니다. 처리할 사람이 분명할 때만 userId도 채우고, 그 사람은 그 그룹의 그룹원이어야 합니다.
- groupId·userId는 도구로 확인한 그룹 id·프로젝트 멤버 id만 씁니다. reason에는 무엇을 근거로 골랐는지 적습니다.
- 근거 ref 형식: ticket:<id>, commit:<sha>, pr:<번호>, doc:<id>. 도구로 확인한 것만 씁니다.
- 맞는 곳이 분명하지 않으면 groupId·userId를 모두 null로 답합니다.`;

/**
 * 추천을 정규화한다(Review Focus 5). 프로젝트에 없는 사람·그룹이거나 이유가 없으면 추천하지 않는다(null).
 * 근거 ref 중 존재하지 않는 것은 제거한다.
 */
export async function normalizeRecommendation(
  db: Db,
  projectId: string,
  r: RecommendResult,
  ctx: EvidenceCtx,
  selfId: string,
): Promise<Recommendation> {
  const reason = r.reason.trim();
  if ((!r.groupId && !r.userId) || !reason) return NO_RECOMMENDATION;
  let target: Target;
  try {
    target = await validateTarget(db, projectId, { groupId: r.groupId, userId: r.userId });
  } catch (e) {
    if (e instanceof InvalidTargetError) return NO_RECOMMENDATION;
    throw e;
  }
  return { target, reason, evidence: validEvidence(r.evidence, ctx, selfId) };
}

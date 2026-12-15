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
- 그룹은 증상이 보이는 화면이 아니라 **고쳐야 할 곳(원인이 있을 곳)**으로 고릅니다.
  - 화면에 나온 데이터의 내용이 틀리면(엉뚱한 항목이 포함됨, 번호·날짜 값이 틀림, 저장이 안 되거나 지워지지 않아야 할 것이 지워짐, 권한·계정 상태가 무시됨, 동시에 눌렀을 때 중복) 데이터를 저장·조회·계산하는 쪽(API·DB·인증)을 맡은 그룹입니다.
  - 데이터는 맞는데 보이는 방식이나 조작만 이상하면(배치·표시·버튼·스와이프·화면 이동) 화면을 맡은 그룹입니다.
  - 어느 쪽인지 본문과 인터뷰 답으로 가릴 수 없으면 추천하지 않습니다.
- 추천은 미리 채워지는 값일 뿐이고, 결정은 요청자와 리드가 합니다. 부하나 점수로 자동 배정하지 않습니다.
- 기본은 groupId만 채웁니다. 처리할 사람이 분명할 때만 userId도 채우고, 그 사람은 그 그룹의 그룹원이어야 합니다.
- groupId는 getGroups의 groupId, userId는 그 그룹 members의 userId만 씁니다(이름을 넣지 않습니다). reason에는 무엇을 근거로 골랐는지 적습니다.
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
    if (!(e instanceof InvalidTargetError)) throw e;
    // 담당자만 틀렸으면(그룹원이 아니거나 없는 id) 사람만 빼고 그룹 추천은 살린다.
    if (!r.groupId || !r.userId) return NO_RECOMMENDATION;
    try {
      target = await validateTarget(db, projectId, { groupId: r.groupId, userId: null });
    } catch (e2) {
      if (e2 instanceof InvalidTargetError) return NO_RECOMMENDATION;
      throw e2;
    }
  }
  return { target, reason, evidence: validEvidence(r.evidence, ctx, selfId) };
}

import type { AgentRole } from "./profiles";

/** 에이전트 이름·설명의 단일 출처. 관리자 에이전트 화면과 활동 이력의 행위자 표시가 같이 쓴다. */
export const AGENT_ROLE_LABEL: Record<AgentRole, { name: string; hint: string }> = {
  resolver: { name: "해소 검사", hint: "중복이거나 이미 해결된 요청인지 확인해요." },
  lead: { name: "리드(인터뷰)", hint: "빠진 정보를 요청자에게 물어볼 질문을 만들어요." },
  recommender: { name: "대상 추천", hint: "처리할 그룹을 추천해요. 정하는 건 사람이에요." },
  summarizer: { name: "검토 결과 작성", hint: "제출할 때 개발자가 읽기 좋은 AI 검토 결과를 만들어요." },
  repo: { name: "레포 분석", hint: "레포 구조를 개요로 정리해요." },
};

export function agentRoleName(role: string): string {
  return (AGENT_ROLE_LABEL as Record<string, { name: string }>)[role]?.name ?? role;
}

/** 관리자 에이전트 화면에서 그 에이전트 카드로 가는 앵커 id. */
export const agentAnchorId = (role: string) => `agent-${role}`;

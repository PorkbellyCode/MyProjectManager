/** 에이전트 도구의 화면 표시 이름·설명. 도구를 추가하면 여기에도 추가한다(테스트가 확인). */
export const TOOL_LABELS: Record<string, { name: string; description: string }> = {
  searchTickets: { name: "비슷한 티켓 찾기", description: "이 프로젝트의 티켓 중 내용이 비슷한 것을 찾아봐요." },
  getDomainDocs: { name: "도메인 지식 읽기", description: "관리자 화면에 등록한 업무 규칙·용어 문서를 읽어요." },
  listRecentChanges: { name: "최근 코드 변경 보기", description: "연결된 레포의 최근 커밋과 PR을 확인해요." },
  getRepoOverview: { name: "레포 구조 보기", description: "레포 분석 결과(모듈·화면·API)를 참고해요." },
  getGroups: { name: "그룹·담당 범위 보기", description: "그룹과 각 그룹이 맡는 범위를 확인해요." },
};

/** 모르는 도구 이름은 원래 이름 그대로 보여 준다. */
export function toolLabel(toolName: string): { name: string; description: string } {
  return TOOL_LABELS[toolName] ?? { name: toolName, description: "" };
}

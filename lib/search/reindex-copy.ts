/** "검색 색인 다시 만들기" 결과 문구. 연달아 누르면 새로 넣은 건이 0건이라 "이미 대기 중"을 알려 준다. */
export function reindexResultText(r: { queued: number; alreadyQueued: number }): string {
  if (r.queued === 0 && r.alreadyQueued === 0) return "색인할 티켓이 없어요.";
  if (r.queued === 0) return `이미 색인 대기 중인 티켓이 ${r.alreadyQueued}건 있어요. 곧 끝나요.`;
  const head = `티켓 ${r.queued}건을 색인 대기열에 넣었어요.`;
  return r.alreadyQueued > 0 ? `${head} ${r.alreadyQueued}건은 이미 대기 중이에요.` : head;
}

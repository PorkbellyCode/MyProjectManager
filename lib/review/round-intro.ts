/**
 * 질문 라운드 카드의 머리말. 질문 수와, 해소 제안을 본 뒤 "인터뷰 계속"으로 온 것인지에 맞춘다.
 * (해소 카드를 보고 왔는데 "해소된 건은 없어 보여요"라고 하면 방금 본 제안과 어긋난다.)
 */
export function roundIntro(p: { round: number; count: number; afterResolution: boolean }): string {
  const some = p.count === 1 ? "한 가지만" : "몇 가지만";
  if (p.round > 1) return p.count === 1 ? "거의 다 됐어요. 하나만 더 여쭤볼게요." : "거의 다 됐어요. 몇 가지만 더 여쭤볼게요.";
  if (p.afterResolution) return `좋아요, 빨리 처리되도록 ${some} 물을게요.`;
  return `해소된 건은 없어 보여요. 빨리 처리되도록 ${some} 물을게요.`;
}

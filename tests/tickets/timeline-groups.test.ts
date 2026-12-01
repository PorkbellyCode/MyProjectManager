import { describe, expect, test } from "vitest";
import { groupTimeline, splitComments, tokensLabel, type AiReviewGroup, type TimelineEntry } from "@/lib/tickets/timeline-groups";
import type { TimelineActor, TimelineItem } from "@/lib/tickets/timeline";

let seq = 0;
const at = (s: number) => new Date(Date.UTC(2026, 10, 24, 4, 33, s));
const id = () => `id-${String(++seq).padStart(4, "0")}`;

const ev = (s: number, type: string, actor: TimelineActor = { kind: "user", name: "요청자" }): TimelineItem => ({
  at: at(s),
  kind: "event",
  actor,
  data: { id: id(), type, actorId: null, from: null, to: null, reason: null },
});
const judgment = (s: number, extra: Record<string, unknown> = {}): TimelineItem => ({
  at: at(s),
  kind: "judgment",
  actor: { kind: "ai", provider: "anthropic" },
  data: { id: id(), role: "lead", stage: "interview", round: 1, status: "ok", inputTokens: 1000, outputTokens: 500, ...extra },
});
const turn = (s: number, kind: string, response: unknown = null): TimelineItem => ({
  at: at(s),
  kind: "review_turn",
  actor: { kind: "ai", provider: "anthropic" },
  data: { id: id(), kind, round: 1, payload: {}, response },
});
const comment = (s: number): TimelineItem => ({ at: at(s), kind: "comment", actor: { kind: "user", name: "요청자" }, data: { id: id(), body: "댓글" } });

const isGroup = (e: TimelineEntry): e is AiReviewGroup => e.kind === "ai_review";
const idOf = (e: TimelineEntry) => (isGroup(e) ? "group" : (e.data as { type?: string }).type ?? e.kind);

describe("groupTimeline", () => {
  test("빈 목록은 빈 목록", () => {
    expect(groupTimeline([])).toEqual([]);
  });

  test("검토가 없으면 묶음 없이 최신순으로만 돌려준다", () => {
    const a = ev(1, "created");
    const b = comment(2);
    const c = ev(3, "claim");
    expect(groupTimeline([a, b, c])).toEqual([c, b, a]);
  });

  test("요청 이벤트와 제출 이벤트는 묶음 밖, 판단·질문·답변·AI/시스템 이벤트는 안", () => {
    const created = ev(0, "created");
    const request = ev(1, "requestReview");
    const j1 = judgment(2);
    const q = turn(3, "questions", { answers: [{ questionId: "q1", value: "a" }] });
    const ready = ev(4, "stageReady", { kind: "system" });
    const j2 = judgment(5);
    const submit = ev(6, "submit");
    const out = groupTimeline([created, request, j1, q, ready, j2, submit]);
    expect(out.map(idOf)).toEqual(["submit", "group", "requestReview", "created"]);
    const g = out[1] as AiReviewGroup;
    expect(g.items).toEqual([j1, q, ready, j2]);
  });

  test("묶음 내부는 시간순(오래된 것부터)", () => {
    const items = [ev(1, "requestReview"), judgment(2), turn(3, "questions"), judgment(4)];
    const g = groupTimeline(items).find(isGroup)!;
    expect(g.items.map((i) => i.at.getTime())).toEqual([at(2), at(3), at(4)].map((d) => d.getTime()));
    expect(g.from).toEqual(at(2));
    expect(g.to).toEqual(at(4));
  });

  test("검토가 두 번이면 묶음도 두 개, 전체는 최신순", () => {
    const items = [ev(1, "requestReview"), judgment(2), ev(3, "withdraw"), ev(4, "requestReview"), judgment(5), turn(6, "questions"), ev(7, "submit")];
    const out = groupTimeline(items);
    expect(out.map(idOf)).toEqual(["submit", "group", "requestReview", "withdraw", "group", "requestReview"]);
    expect((out[1] as AiReviewGroup).items).toHaveLength(2);
    expect((out[4] as AiReviewGroup).items).toHaveLength(1);
  });

  test("판단 수·인터뷰 라운드 수·토큰 합(입력+출력)", () => {
    const items = [
      ev(1, "requestReview"),
      judgment(2, { inputTokens: 40000, outputTokens: 2000 }),
      turn(3, "questions"),
      turn(4, "questions", { answers: [] }),
      judgment(5, { inputTokens: 15000, outputTokens: 3000 }),
      turn(6, "ready"),
      ev(7, "submit"),
    ];
    const g = groupTimeline(items).find(isGroup)!;
    expect(g.judgments).toBe(2);
    expect(g.rounds).toBe(2);
    expect(g.tokens).toBe(60000);
    expect(g.failed).toBe(false);
  });

  test("토큰 값이 없으면 null", () => {
    const items = [ev(1, "requestReview"), judgment(2, { inputTokens: null, outputTokens: null })];
    expect(groupTimeline(items).find(isGroup)!.tokens).toBeNull();
  });

  test("묶음 안 판단이 failed면 failed 표시", () => {
    const items = [ev(1, "requestReview"), judgment(2), judgment(3, { status: "failed" }), turn(4, "failed"), ev(5, "stageFailed", { kind: "system" })];
    expect(groupTimeline(items).find(isGroup)!.failed).toBe(true);
  });

  test("사람 댓글이 검토 중간에 있으면 묶음이 나뉜다", () => {
    const items = [ev(1, "requestReview"), judgment(2), comment(3), judgment(4), turn(5, "questions"), ev(6, "submit")];
    const out = groupTimeline(items);
    expect(out.map(idOf)).toEqual(["submit", "group", "comment", "group", "requestReview"]);
    expect((out[3] as AiReviewGroup).items).toHaveLength(1);
    expect((out[1] as AiReviewGroup).items).toHaveLength(2);
  });

  test("검토를 이어 가요(인터뷰 답)는 같은 검토의 일부라 묶음 안, 한 검토는 한 묶음", () => {
    const cont = ev(3, "continueReview");
    const items = [ev(1, "requestReview"), judgment(2), turn(2, "questions", { answers: [] }), cont, judgment(4), turn(5, "questions"), ev(6, "continueReview"), judgment(7), ev(8, "submit")];
    const out = groupTimeline(items);
    expect(out.map(idOf)).toEqual(["submit", "group", "requestReview"]);
    const g = out[1] as AiReviewGroup;
    expect(g.items).toHaveLength(7);
    expect(g.items).toContain(cont);
    expect(g.rounds).toBe(2);
    expect(g.judgments).toBe(3);
  });

  test("검토 밖(제출 뒤)의 AI·시스템 이벤트와 판단은 묶지 않는다", () => {
    const items = [ev(1, "requestReview"), judgment(2), ev(3, "submit"), ev(4, "ai_note", { kind: "ai" }), judgment(5, { role: "summarizer" })];
    const out = groupTimeline(items);
    expect(out.map(idOf)).toEqual(["judgment", "ai_note", "submit", "group", "requestReview"]);
  });

  test("요청 직후 아무것도 없으면 묶음을 만들지 않는다", () => {
    expect(groupTimeline([ev(1, "requestReview"), ev(2, "withdraw")]).some(isGroup)).toBe(false);
  });

  test("시스템이 낸 종결 이벤트도 검토를 끝낸다(그 뒤 판단은 묶지 않는다)", () => {
    const items = [ev(1, "requestReview"), judgment(2), ev(3, "close", { kind: "system" }), judgment(4)];
    const out = groupTimeline(items);
    expect(out.map(idOf)).toEqual(["judgment", "close", "group", "requestReview"]);
  });
});

describe("tokensLabel (형준 결정: 사이트 전체 k 표기 통일)", () => {
  test.each([
    [0, "0"],
    [530, "530"],
    [999, "999"],
    [1000, "1k"],
    [2767, "2.8k"],
    [5300, "5.3k"],
    [9960, "10k"],
    [50000, "50k"],
    [58049, "58k"],
    [999_900, "1M"],
    [1_250_000, "1.3M"],
  ])("%i -> %s", (n, label) => {
    expect(tokensLabel(n)).toBe(label);
  });
});

describe("splitComments", () => {
  test("빈 목록은 둘 다 빈 목록", () => {
    expect(splitComments([])).toEqual({ history: [], comments: [] });
  });

  test("댓글은 시간순(오래된 것부터) 그대로 댓글 쪽, 나머지는 이력 쪽에 순서를 지켜 남는다", () => {
    const a = ev(1, "created");
    const c1 = comment(2);
    const b = ev(3, "claim");
    const c2 = comment(4);
    const j = judgment(5);
    expect(splitComments([a, c1, b, c2, j])).toEqual({ history: [a, b, j], comments: [c1, c2] });
  });

  test("댓글이 없으면 이력은 입력 그대로", () => {
    const items = [ev(1, "created"), ev(2, "close")];
    expect(splitComments(items)).toEqual({ history: items, comments: [] });
  });
});

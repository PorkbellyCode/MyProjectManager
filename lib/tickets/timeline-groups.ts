import type { TimelineItem } from "./timeline";

/** 한 번의 AI 검토 과정을 한 줄로 묶은 항목. `items`는 시간순(오래된 것부터). */
export type AiReviewGroup = {
  kind: "ai_review";
  items: TimelineItem[];
  from: Date;
  to: Date;
  /** 묶음 안 판단 수. */
  judgments: number;
  /** 인터뷰 질문 카드(라운드) 수. */
  rounds: number;
  /** 묶음 안 판단들의 입력+출력 토큰 합. 값이 하나도 없으면 null. */
  tokens: number | null;
  /** 묶음 안에 실패한 판단·실패 카드가 있다. */
  failed: boolean;
};

export type TimelineEntry = TimelineItem | AiReviewGroup;

const eventType = (item: TimelineItem) => (item.kind === "event" ? (item.data as { type?: string }).type : undefined);

/** 이 이벤트부터 AI 검토 과정이 시작된다. 이벤트 자체는 묶음 밖에 보인다. */
const startsReview = (item: TimelineItem) => eventType(item) === "requestReview";
/** 인터뷰 답을 보내 검토를 이어 가는 이벤트. 같은 검토의 일부라 검토 중이면 묶음 안에 둔다. */
const continuesReview = (item: TimelineItem) => eventType(item) === "continueReview";

/** 검토를 끝내는 이벤트 종류. 행위자가 사람이든 시스템이든 묶음은 여기서 닫힌다. */
const ENDS_REVIEW = new Set(["submit", "withdraw", "close", "accept", "claim", "transfer", "hold", "resolve", "confirmFixed", "reopen", "reopenClosed"]);

/** 토큰 합을 "약 6만"·"약 3천"으로. 9500 이상은 "10천"이 되지 않도록 만 단위로 쓴다. */
/** 토큰 수 표기(사이트 전체 통일): 1000 미만은 그대로, 그 위는 "2.8k"·"50k"·"1.3M"(10 미만만 소수 한 자리). */
export function tokensLabel(n: number): string {
  if (n < 1000) return String(n);
  const unit = (v: number, suffix: string) => {
    const r = v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
    return `${r}${suffix}`;
  };
  const k = n / 1000;
  if (Math.round(k) < 1000 && !(k >= 999.5)) return unit(k, "k");
  return unit(n / 1_000_000, "M");
}

function summarize(items: TimelineItem[]): AiReviewGroup {
  let judgments = 0;
  let rounds = 0;
  let tokens: number | null = null;
  let failed = false;
  for (const it of items) {
    if (it.kind === "judgment") {
      const d = it.data as { status?: string; inputTokens?: number | null; outputTokens?: number | null };
      judgments += 1;
      if (d.status === "failed") failed = true;
      if (d.inputTokens != null || d.outputTokens != null) tokens = (tokens ?? 0) + (d.inputTokens ?? 0) + (d.outputTokens ?? 0);
    } else if (it.kind === "review_turn") {
      const kind = (it.data as { kind?: string }).kind;
      if (kind === "questions") rounds += 1;
      if (kind === "failed") failed = true;
    }
  }
  return { kind: "ai_review", items, from: items[0].at, to: items[items.length - 1].at, judgments, rounds, tokens, failed };
}

/**
 * 시간순 타임라인을 최신순 화면 목록으로 바꾼다. "AI 검토를 요청했어요" 다음부터
 * 사람의 행동(제출·철회·종결 등 상태 이벤트, 댓글) 직전까지의 판단·검토 카드·AI/시스템 이벤트를 한 묶음으로 만든다.
 * 인터뷰를 이어 가는 "검토를 이어 가요"는 같은 검토의 일부라 묶음 안에 둔다. 그 밖의 사람의 행동은 늘 묶음 밖에 보이고,
 * 댓글은 검토를 끝내지 않지만 묶음을 둘로 나눈다. 입력은 시간순이어야 한다.
 */
export function groupTimeline(items: TimelineItem[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  let reviewing = false;
  let open: TimelineItem[] = [];
  const flush = () => {
    if (open.length) out.push(summarize(open));
    open = [];
  };

  for (const item of items) {
    const human = item.kind === "comment" || (item.kind === "event" && item.actor.kind === "user");
    if (reviewing && continuesReview(item)) {
      open.push(item);
    } else if (item.kind === "event" && ENDS_REVIEW.has(eventType(item) ?? "")) {
      flush();
      out.push(item);
      reviewing = false;
    } else if (human) {
      flush();
      out.push(item);
      if (item.kind === "event") reviewing = startsReview(item);
    } else if (reviewing) {
      open.push(item);
    } else {
      out.push(item);
    }
  }
  flush();
  return out.reverse();
}

/** 시간순 타임라인에서 댓글을 따로 뗀다. 댓글은 대화 순서(오래된 것부터), 나머지는 활동 이력. 둘 다 입력 순서를 지킨다. */
export function splitComments(items: TimelineItem[]): { history: TimelineItem[]; comments: TimelineItem[] } {
  const history: TimelineItem[] = [];
  const comments: TimelineItem[] = [];
  for (const it of items) (it.kind === "comment" ? comments : history).push(it);
  return { history, comments };
}

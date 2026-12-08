import { createLoader, parseAsArrayOf, parseAsString, parseAsStringLiteral } from "nuqs/server";
import type { TicketStatus, Urgency } from "@/lib/db/schema/tickets";

/**
 * 목록 뷰와 필터(URL `?view=all&urgency=high,urgent&status=queued&group=mine&assignee=…&requester=…`). 서버(page)와 클라이언트(nuqs)가 같은 파서를 쓴다.
 * `nuqs/server`에서 가져와 "use client" 경계 없이 양쪽에서 import할 수 있다. DB 접근 없음.
 */

export const VIEWS = ["mine", "all", "ai"] as const;
export type TicketView = (typeof VIEWS)[number];

export const VIEW_LABEL: Record<TicketView, string> = {
  mine: "내 티켓",
  all: "전체",
  ai: "AI 검토",
};

export const VIEW_HINT: Record<TicketView, string> = {
  mine: "나에게 배정된 티켓과 내가 보낸 요청",
  all: "이 프로젝트에 제출된 모든 티켓",
  ai: "제출 전 티켓(내가 작성 중인 것, 검토 중·답변 대기·AI로 해결·응답 없음)",
};

/** 탭(순서 = 화면 순서). 역할과 상관없이 같다. */
export function viewsFor(): TicketView[] {
  return [...VIEWS];
}

export const defaultView = (): TicketView => "mine";

/** 내 티켓 배지: 할 일(내가 처리), 확인 필요(내 요청이 처리 완료), 요청(내 요청이 처리 대기). */
export type TicketBadge = "todo" | "confirm" | "request";
export const BADGE_LABEL: Record<TicketBadge, string> = { todo: "할 일", confirm: "확인 필요", request: "요청" };

/** 목록 필터에 쓰는 상태(작성·검토 단계는 뺀다). */
export const FILTER_STATUSES = ["queued", "assigned", "in_progress", "on_hold", "resolved", "closed"] as const satisfies readonly TicketStatus[];
/** AI 검토 탭의 상태. 작성 중(draft)은 작성자 본인에게만 보인다(visibleTo). */
export const AI_STATUSES = ["draft", "ai_reviewing", "awaiting_requester", "withdrawn_ai_resolved", "expired"] as const satisfies readonly TicketStatus[];
export const FILTER_URGENCIES = ["low", "normal", "high", "urgent"] as const satisfies readonly Urgency[];

/** 이 탭에서 고를 수 있는 상태 칩. */
export const statusOptions = (view: TicketView): readonly TicketStatus[] => (view === "ai" ? AI_STATUSES : FILTER_STATUSES);

/** 그룹 필터 특수 값: 내 그룹, 미배정(그룹·담당자 모두 없음). 그 밖의 값은 그룹 id. */
export const GROUP_MINE = "mine";
export const GROUP_NONE = "none";
/** 담당자 필터 특수 값: 담당자 없음(그룹 큐에 있는 티켓 포함). 그 밖의 값은 사람 id. */
export const ASSIGNEE_NONE = "none";

export const listParsers = {
  view: parseAsStringLiteral(VIEWS),
  urgency: parseAsArrayOf(parseAsStringLiteral(FILTER_URGENCIES)).withDefault([]),
  status: parseAsArrayOf(parseAsStringLiteral([...FILTER_STATUSES, ...AI_STATUSES])).withDefault([]),
  group: parseAsArrayOf(parseAsString).withDefault([]),
  assignee: parseAsString,
  requester: parseAsString,
};

export const loadListParams = createLoader(listParsers);

/** 목록은 한 번에 최대 이만큼 보여 준다(배지 → 긴급도 → 최근 변경 순). 넘치면 필터로 좁히도록 안내한다. */
export const LIST_CAP = 100;

import type { NotificationView } from "./queries";

/** 알림 한 건의 화면용 모양. 알림 화면과 상단 바 팝오버(GET /api/notifications)가 같이 쓴다. */
export type NotificationItem = {
  id: string;
  kind: string;
  at: string;
  time: string;
  read: boolean;
  reason: string | null;
  actorName: string | null;
  ticket: { id: string; number: number; title: string; projectId: string; projectName: string };
};

const fmt = new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" });

export function toNotificationItems(rows: NotificationView[]): NotificationItem[] {
  return rows.map((n) => ({
    id: n.id,
    kind: n.kind,
    at: n.createdAt.toISOString(),
    time: fmt.format(n.createdAt),
    read: n.readAt !== null,
    reason: n.reason,
    actorName: n.actorName,
    ticket: n.ticket,
  }));
}

/** 알림이 둘 이상의 프로젝트에 걸치면 항목에 프로젝트 이름을 보여준다. */
export const showProjectName = (items: NotificationItem[]) => new Set(items.map((i) => i.ticket.projectId)).size > 1;

import { notificationLabel } from "@/lib/notifications/labels";
import type { NotificationItem } from "@/lib/notifications/items";
import { ticketRef } from "@/lib/tickets/labels";
import { cn } from "@/lib/utils";

/**
 * 알림 한 건(링크). 알림 화면 목록과 상단 바 팝오버가 같이 쓴다.
 * 읽지 않음 점, 종류 문구, 티켓 번호·제목, (프로젝트 · ) 행위자 · 사유, 시각.
 */
export function NotificationRow({
  item,
  read,
  showProject,
  href,
  onClick,
  compact = false,
}: {
  item: NotificationItem;
  read: boolean;
  showProject: boolean;
  href: string;
  onClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  compact?: boolean;
}) {
  const n = item;
  return (
    <a
      href={href}
      onClick={onClick}
      className={cn(
        "flex items-start text-text no-underline transition-colors duration-150 hover:bg-sunken/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40",
        compact ? "gap-3 px-4 py-3" : "gap-4 px-6 py-4",
      )}
    >
      <span className="flex h-6 w-2.5 shrink-0 items-center justify-center">
        <span aria-hidden className={cn("size-2 rounded-full transition-opacity duration-300", read ? "opacity-0" : "bg-brand")} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={cn("text-[15px] leading-[1.5]", read ? "text-muted-text" : "font-medium")}>{notificationLabel(n.kind)}</span>
        <span className="flex min-w-0 items-baseline gap-2 text-sm">
          <span className="shrink-0 font-mono text-[13px] text-faint">{ticketRef(n.ticket.number)}</span>
          <span className="min-w-0 truncate">{n.ticket.title}</span>
        </span>
        {(n.actorName || n.reason || showProject) && (
          <span className="flex flex-wrap items-center gap-x-2 text-[13px] text-faint">
            {showProject && <span>{n.ticket.projectName}</span>}
            {n.actorName && <span>{n.actorName}</span>}
            {n.reason && <span className="min-w-0 truncate text-muted-text">“{n.reason}”</span>}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <time dateTime={n.at} className="font-mono text-xs text-faint">
          {n.time}
        </time>
        {!read && <span className="text-[11px] text-faint">읽지 않음</span>}
      </span>
    </a>
  );
}

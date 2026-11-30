import type { TicketStatus } from "@/lib/db/schema/tickets";
import { STATUS_DOT, STATUS_LABEL } from "@/lib/tickets/labels";
import { cn } from "@/lib/utils";

/** 상태는 색 점 + 글자(색만으로 구분하지 않는다). 점 색은 0.3초에 걸쳐 바뀐다. */
export function StatusDot({ status, className }: { status: TicketStatus; className?: string }) {
  return <span aria-hidden className={cn("status-dot inline-block size-[7px] shrink-0 rounded-full", className)} style={{ backgroundColor: STATUS_DOT[status] }} />;
}

export function StatusText({ status, className }: { status: TicketStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <StatusDot status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}

const pill = "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-sunken px-2 py-px text-xs font-medium text-text";

/** 이력 한 줄 안의 작은 상태 배지: 색 점 + 상태 이름. */
export function StatusBadge({ status, className }: { status: TicketStatus; className?: string }) {
  return (
    <span className={cn(pill, className)}>
      <StatusDot status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}

/** 상태가 아닌 분류(종결 사유·철회 종류)를 같은 모양의 작은 배지로. */
export function TagBadge({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn(pill, className)}>{children}</span>;
}

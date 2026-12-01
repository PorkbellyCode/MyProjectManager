"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { deleteNotificationsAction, markNotificationsReadAction } from "@/app/p/[projectId]/tickets/actions";
import { NOTIFICATIONS_CHANGED } from "@/lib/notifications/labels";
import type { NotificationItem } from "@/lib/notifications/items";
import { NotificationRow } from "./notification-row";
import { listStagger } from "@/lib/motion";

const notifyBadge = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

/**
 * 최근 알림 목록. 항목을 누르면 먼저 읽음으로 표시하고(서버) 그 티켓으로 간다.
 * 링크라서 새 탭 열기·키보드 이동이 그대로 되고, 읽음 처리가 실패해도 이동은 막지 않는다.
 */
export function NotificationList({ items: initial, showProject }: { items: NotificationItem[]; showProject: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [read, setRead] = useState<Set<string>>(() => new Set(initial.filter((i) => i.read).map((i) => i.id)));
  const [pendingAll, startAll] = useTransition();
  const [pendingClear, startClear] = useTransition();
  const unread = items.filter((i) => !read.has(i.id)).length;
  const readCount = items.length - unread;

  async function markOne(item: NotificationItem) {
    setRead((s) => new Set(s).add(item.id));
    const r = await markNotificationsReadAction({ ids: [item.id] }).catch(() => null);
    if (!r || !r.ok) {
      setRead((s) => {
        const next = new Set(s);
        next.delete(item.id);
        return next;
      });
      toast.error("읽음 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
      return;
    }
    notifyBadge();
  }

  async function removeOne(item: NotificationItem) {
    const before = items;
    setItems((list) => list.filter((i) => i.id !== item.id));
    const r = await deleteNotificationsAction({ ids: [item.id] }).catch(() => null);
    if (!r || !r.ok) {
      setItems(before);
      toast.error("삭제하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
      return;
    }
    toast.success("알림을 삭제했어요.");
    notifyBadge();
  }

  function clearRead() {
    startClear(async () => {
      const r = await deleteNotificationsAction({ readOnly: true }).catch(() => null);
      if (!r || !r.ok) {
        toast.error("삭제하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
        return;
      }
      setItems((list) => list.filter((i) => !read.has(i.id)));
      toast.success(`읽은 알림 ${r.count}건을 삭제했어요.`);
    });
  }

  async function open(e: React.MouseEvent<HTMLAnchorElement>, item: NotificationItem, href: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (!read.has(item.id)) {
      setRead((s) => new Set(s).add(item.id));
      await markNotificationsReadAction({ ids: [item.id] }).catch(() => null);
      notifyBadge();
    }
    router.push(href);
  }

  function readAll() {
    startAll(async () => {
      const r = await markNotificationsReadAction({}).catch(() => null);
      if (!r || !r.ok) {
        toast.error("읽음 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
        return;
      }
      setRead(new Set(items.map((i) => i.id)));
      notifyBadge();
      router.refresh();
    });
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-[14px] border border-dashed border-line bg-surface px-6 py-16 text-center">
        <p className="text-[15px] font-medium">아직 알림이 없어요</p>
        <p className="max-w-sm text-sm text-muted-text">요청했거나 맡은 티켓이 바뀌면 여기에 모여요.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-muted-text" aria-live="polite">
          {unread > 0 ? `읽지 않은 알림 ${unread}건` : "모두 읽었어요"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="rounded-[10px]" disabled={readCount === 0 || pendingClear} onClick={clearRead}>
            {pendingClear ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
            읽은 알림 삭제
          </Button>
          <Button type="button" variant="outline" className="rounded-[10px]" disabled={unread === 0 || pendingAll} onClick={readAll}>
            {pendingAll ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCheck aria-hidden />}
            모두 읽음
          </Button>
        </div>
      </div>
      <ul className="overflow-hidden rounded-[14px] border border-line bg-surface">
        {items.map((n, i) => {
          const isRead = read.has(n.id);
          const href = `/p/${n.ticket.projectId}/tickets/${n.ticket.id}`;
          return (
            <li key={n.id} className="rise border-b border-line last:border-b-0" style={listStagger(i, 0.03)}>
              <NotificationRow
                item={n}
                read={isRead}
                showProject={showProject}
                href={href}
                onClick={(e) => void open(e, n, href)}
                onMarkRead={() => void markOne(n)}
                onDelete={() => void removeOne(n)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationRow } from "@/components/notifications/notification-row";
import { deleteNotificationsAction, markNotificationsReadAction } from "@/app/p/[projectId]/tickets/actions";
import { NOTIFICATIONS_CHANGED } from "@/lib/notifications/labels";
import { showProjectName, type NotificationItem } from "@/lib/notifications/items";

const notifyBadge = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; items: NotificationItem[]; unreadTotal: number };

/**
 * 알림 팝오버 안쪽. 열릴 때마다(= 마운트될 때마다) 최신 10건을 서버에서 다시 가져온다.
 * 항목을 누르면 읽음 처리 → 배지 갱신 → 티켓으로 이동 → onClose. 읽음 처리가 실패해도 이동은 막지 않는다.
 */
export function NotificationPopoverBody({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [pendingAll, startAll] = useTransition();
  const [readAllFailed, setReadAllFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/notifications", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as { items: NotificationItem[]; unreadTotal: number };
      })
      .then(({ items, unreadTotal }) => !cancelled && setLoad({ status: "ready", items, unreadTotal }))
      .catch(() => !cancelled && setLoad({ status: "error" }));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const items = load.status === "ready" ? load.items : [];
  const unread = load.status === "ready" ? load.unreadTotal : 0;
  const [opening, setOpening] = useState(false);
  /** ids가 없으면 전부. 목록의 읽지 않음 표시와 전체 읽지 않은 수를 함께 맞춘다. */
  const markRead = (ids?: string[]) =>
    setLoad((l) => {
      if (l.status !== "ready") return l;
      const flipped = l.items.filter((i) => !i.read && (!ids || ids.includes(i.id))).length;
      return {
        status: "ready",
        items: l.items.map((i) => (!ids || ids.includes(i.id) ? { ...i, read: true } : i)),
        unreadTotal: ids ? Math.max(0, l.unreadTotal - flipped) : 0,
      };
    });

  function retry() {
    setLoad({ status: "loading" });
    setAttempt((a) => a + 1);
  }

  async function open(e: React.MouseEvent<HTMLAnchorElement>, item: NotificationItem, href: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (opening) return; // 더블클릭으로 두 번 처리하지 않는다
    setOpening(true);
    if (!item.read) {
      markRead([item.id]);
      await markNotificationsReadAction({ ids: [item.id] }).catch(() => null);
      notifyBadge();
    }
    router.push(href);
    onClose();
  }

  const [rowFailed, setRowFailed] = useState<string | null>(null);

  async function markOne(item: NotificationItem) {
    setRowFailed(null);
    markRead([item.id]);
    const r = await markNotificationsReadAction({ ids: [item.id] }).catch(() => null);
    if (!r || !r.ok) return setRowFailed("읽음 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
    notifyBadge();
  }

  async function removeOne(item: NotificationItem) {
    setRowFailed(null);
    const r = await deleteNotificationsAction({ ids: [item.id] }).catch(() => null);
    if (!r || !r.ok) return setRowFailed("삭제하지 못했어요. 잠시 뒤에 다시 시도해 주세요.");
    setLoad((l) =>
      l.status !== "ready"
        ? l
        : { status: "ready", items: l.items.filter((i) => i.id !== item.id), unreadTotal: item.read ? l.unreadTotal : Math.max(0, l.unreadTotal - 1) },
    );
    notifyBadge();
  }

  function readAll() {
    setReadAllFailed(false);
    startAll(async () => {
      const r = await markNotificationsReadAction({}).catch(() => null);
      if (!r || !r.ok) {
        setReadAllFailed(true);
        return;
      }
      markRead();
      notifyBadge();
    });
  }

  const showProject = showProjectName(items);

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">알림</h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-[10px]"
          disabled={unread === 0 || pendingAll}
          onClick={readAll}
        >
          {pendingAll ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCheck aria-hidden />}
          모두 읽음
        </Button>
      </div>

      {rowFailed && (
        <p role="alert" className="border-b border-line px-4 py-2 text-xs text-destructive">
          {rowFailed}
        </p>
      )}
      {readAllFailed && (
        <p role="alert" className="border-b border-line px-4 py-2 text-xs text-destructive">
          읽음 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.
        </p>
      )}

      <div className="max-h-[min(28rem,70vh)] overflow-y-auto">
        {load.status === "loading" && (
          <div role="status" aria-label="알림을 불러오는 중" className="flex flex-col gap-4 px-4 py-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex animate-pulse flex-col gap-2">
                <div className="h-4 w-2/3 rounded bg-sunken" />
                <div className="h-3.5 w-full rounded bg-sunken" />
              </div>
            ))}
          </div>
        )}
        {load.status === "error" && (
          <div role="alert" className="flex flex-col items-center gap-3 px-4 py-8 text-center">
            <p className="text-sm text-muted-text">알림을 불러오지 못했어요</p>
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              다시 시도
            </Button>
          </div>
        )}
        {load.status === "ready" && items.length === 0 && (
          <p className="px-4 py-10 text-center text-sm text-muted-text">새 알림이 없어요</p>
        )}
        {load.status === "ready" && items.length > 0 && (
          <ul>
            {items.map((n) => {
              const href = `/p/${n.ticket.projectId}/tickets/${n.ticket.id}`;
              return (
                <li key={n.id} className="border-b border-line last:border-b-0">
                  <NotificationRow
                    compact
                    item={n}
                    read={n.read}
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
        )}
      </div>

      <div className="border-t border-line p-2">
        <Link
          href="/notifications"
          onClick={onClose}
          className="flex w-full items-center justify-center rounded-lg px-3 py-2 text-sm text-muted-text transition-colors pointer-coarse:min-h-11 hover:bg-sunken hover:text-text"
        >
          전체 알림 보기 →
        </Link>
      </div>
    </>
  );
}

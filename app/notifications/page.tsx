import { Suspense } from "react";
import { redirect } from "next/navigation";
import { PageFallback, PageFrame } from "@/components/app-shell/page-frame";
import { NotificationList } from "@/components/notifications/notification-list";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { showProjectName, toNotificationItems } from "@/lib/notifications/items";
import { listNotifications, NOTIFICATION_LIMIT } from "@/lib/notifications/queries";

export const metadata = { title: "알림" };

export default function NotificationsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Notifications />
    </Suspense>
  );
}

async function Notifications() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const rows = await listNotifications(db, user.id);
  const items = toNotificationItems(rows);
  const showProject = showProjectName(items);
  return (
    <PageFrame title="알림" description={`내가 요청했거나 맡은 티켓의 변화를 최근 ${NOTIFICATION_LIMIT}건까지 모아 보여줘요.`}>
      <NotificationList items={items} showProject={showProject} />
    </PageFrame>
  );
}

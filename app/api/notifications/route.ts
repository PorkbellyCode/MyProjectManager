import { connection } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { toNotificationItems } from "@/lib/notifications/items";
import { countUnread, listNotifications } from "@/lib/notifications/queries";

const POPOVER_LIMIT = 10;

// 상단 바 알림 팝오버가 열릴 때마다 호출한다. 내 알림 최근 10건(새것부터).
export async function GET(): Promise<Response> {
  await connection();
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const [rows, unreadTotal] = await Promise.all([listNotifications(db, user.id, POPOVER_LIMIT), countUnread(db, user.id)]);
  // unreadTotal: 10건 밖의 것까지 센 읽지 않은 수(모두 읽음 버튼의 활성 기준).
  return Response.json({ items: toNotificationItems(rows), unreadTotal }, { headers: { "Cache-Control": "no-store" } });
}

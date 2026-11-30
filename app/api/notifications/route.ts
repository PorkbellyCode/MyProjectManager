import { connection } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { toNotificationItems } from "@/lib/notifications/items";
import { listNotifications } from "@/lib/notifications/queries";

const POPOVER_LIMIT = 10;

// 상단 바 알림 팝오버가 열릴 때마다 호출한다. 내 알림 최근 10건(새것부터).
export async function GET(): Promise<Response> {
  await connection();
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const rows = await listNotifications(db, user.id, POPOVER_LIMIT);
  return Response.json({ items: toNotificationItems(rows) }, { headers: { "Cache-Control": "no-store" } });
}

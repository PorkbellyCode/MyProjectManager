import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/db";
import { makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { notifications, ticketEvents } from "@/lib/db/schema";
import { createDraft } from "@/lib/tickets/service";
import { GET } from "@/app/api/notifications/route";
import { deleteNotifications } from "@/lib/notifications/queries";

// connection()은 요청 스코프 밖에서 호출하면 던지므로 테스트에서는 no-op으로 대체한다.
vi.mock("next/server", () => ({ connection: async () => {} }));

const holder = vi.hoisted(() => ({ db: undefined as unknown, userId: null as string | null }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db as object, p) }) }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  getSessionUser: async () => (holder.userId ? { id: holder.userId, email: "x@example.com", name: "x" } : null),
}));

describe("GET /api/notifications", () => {
  let db: Db;
  let close: () => Promise<void>;
  let me: { id: string };
  let other: { id: string };
  let projectId: string;
  let ticketId: string;

  async function notify(userId: string, kind: string, at: Date, reason: string | null = null) {
    const [ev] = await db
      .insert(ticketEvents)
      .values({ ticketId, actorId: other.id, actorKind: "user", type: kind, reason })
      .returning();
    await db.insert(notifications).values({ userId, ticketId, eventId: ev.id, kind, createdAt: at });
  }

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    holder.db = db;
    const auth = createAuth(db);
    me = await signUp(auth, "me@example.com", "나");
    other = await signUp(auth, "other@example.com", "상대");
    const p = await makeProject(db, auth, "np-proj", me.id, { name: "알림 프로젝트" });
    projectId = p.project.id;
    const t = await createDraft(db, { projectId, authorId: me.id, title: "알림 티켓", body: "본문", category: "defect", urgency: "normal" });
    ticketId = t.id;
  });
  afterAll(async () => close());
  beforeEach(async () => {
    await db.delete(notifications);
    holder.userId = me.id;
  });

  test("비로그인은 401", async () => {
    holder.userId = null;
    const res = await GET();
    expect(res.status).toBe(401);
  });

  test("본인 알림만, 새것부터, 최대 10건", async () => {
    const base = Date.UTC(2026, 10, 1);
    for (let i = 0; i < 12; i++) await notify(me.id, "commented", new Date(base + i * 60_000), `사유 ${i}`);
    await notify(other.id, "close", new Date(base + 99 * 60_000), "남의 것");

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { items, unreadTotal } = (await res.json()) as { unreadTotal: number; items: { reason: string; kind: string; read: boolean; time: string; at: string; actorName: string; ticket: { id: string; projectId: string; projectName: string; number: number; title: string } }[] };
    expect(items).toHaveLength(10);
    expect(unreadTotal).toBe(12); // 10건 밖의 읽지 않은 것도 센다, 남의 것은 제외
    expect(items.map((i) => i.reason)).toEqual(Array.from({ length: 10 }, (_, k) => `사유 ${11 - k}`));
    expect(items.some((i) => i.reason === "남의 것")).toBe(false);
    expect(items[0]).toMatchObject({
      kind: "commented",
      read: false,
      actorName: "상대",
      ticket: { id: ticketId, projectId, projectName: "알림 프로젝트", title: "알림 티켓" },
    });
    expect(typeof items[0].time).toBe("string");
    expect(items[0].at).toBe(new Date(base + 11 * 60_000).toISOString());
  });

  test("알림이 없으면 빈 목록", async () => {
    const res = await GET();
    expect(await res.json()).toEqual({ items: [], unreadTotal: 0 });
  });
  test("지금 멤버가 아닌 프로젝트의 알림은 목록과 개수에서 빠진다", async () => {
    await notify(other.id, "commented", new Date(Date.UTC(2026, 10, 2)));
    holder.userId = other.id; // other는 이 프로젝트 멤버가 아니다(제외된 경우와 같다)
    const res = await GET();
    expect(await res.json()).toEqual({ items: [], unreadTotal: 0 });
  });
  test("알림 삭제: 고른 것만, 읽은 것만, 남의 알림은 그대로, 범위 없으면 아무것도 안 지움", async () => {
    const at = new Date(Date.UTC(2026, 10, 3));
    await notify(me.id, "commented", at, "하나");
    await notify(me.id, "commented", at, "둘");
    await notify(other.id, "commented", at, "남의 것");
    const mine = await db.select().from(notifications).where(eq(notifications.userId, me.id));
    const theirs = await db.select().from(notifications).where(eq(notifications.userId, other.id));

    expect(await deleteNotifications(db, me.id, {})).toBe(0);
    expect(await deleteNotifications(db, me.id, { ids: [theirs[0].id] })).toBe(0); // 남의 알림 id는 무시

    await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, mine[0].id));
    expect(await deleteNotifications(db, me.id, { readOnly: true })).toBe(1);
    expect(await deleteNotifications(db, me.id, { ids: [mine[1].id] })).toBe(1);

    expect(await db.select().from(notifications).where(eq(notifications.userId, me.id))).toHaveLength(0);
    expect(await db.select().from(notifications).where(eq(notifications.userId, other.id))).toHaveLength(1);
  });
});

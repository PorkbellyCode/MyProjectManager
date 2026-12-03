import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { notifications, ticketEvents, tickets } from "@/lib/db/schema";
import type { TicketStatus } from "@/lib/db/schema/tickets";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { EXPIRE_AFTER_MS, EXPIRE_REASON, expireStaleReviews } from "@/lib/review/expire";

const DAY = 24 * 60 * 60 * 1000;

describe("답변 대기 3일 무응답 → 응답 없음", () => {
  let db: Db;
  let close: () => Promise<void>;
  let projectId: string, authorId: string;
  const now = new Date("2026-12-10T00:00:00Z");

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    const auth = createAuth(db);
    const lead = await signUp(auth, "l@x.com", "리드");
    projectId = (await makeProject(db, auth, "exp", lead.id)).project.id;
    authorId = lead.id;
  });
  afterAll(async () => close());

  const ticket = async (title: string, status: TicketStatus, idleMs: number) => {
    const d = await createDraft(db, { projectId, authorId, title, body: "", category: "defect", urgency: "normal" });
    const [t] = await db.update(tickets).set({ status, updatedAt: new Date(now.getTime() - idleMs) }).where(eq(tickets.id, d.id)).returning();
    return t;
  };
  const statusOf = async (id: string) => (await db.select({ s: tickets.status }).from(tickets).where(eq(tickets.id, id)))[0].s;

  test("3일이 3일인지", () => expect(EXPIRE_AFTER_MS).toBe(3 * DAY));

  test("3일 넘은 답변 대기만 응답 없음으로, 이벤트 1개(사유), 알림 없음", async () => {
    const old = await ticket("오래된 대기", "awaiting_requester", 3 * DAY + 60_000);
    const fresh = await ticket("아직 대기", "awaiting_requester", 3 * DAY - 60 * 60_000);
    const reviewing = await ticket("검토 중", "ai_reviewing", 10 * DAY);
    const draft = await ticket("초안", "draft", 10 * DAY);
    expect(await expireStaleReviews(db, now)).toBe(1);
    expect(await statusOf(old.id)).toBe("expired");
    expect(await statusOf(fresh.id)).toBe("awaiting_requester");
    expect(await statusOf(reviewing.id)).toBe("ai_reviewing");
    expect(await statusOf(draft.id)).toBe("draft");
    const evs = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, old.id), eq(ticketEvents.type, "expire")));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ actorKind: "system", reason: EXPIRE_REASON });
    expect(await db.select().from(notifications).where(eq(notifications.ticketId, old.id))).toHaveLength(0);
    expect(await expireStaleReviews(db, now)).toBe(0);
  });

  test("대상을 고른 뒤 요청자가 먼저 답하면(version 변경) 건너뛰고 예외 없음", async () => {
    const t = await ticket("경합", "awaiting_requester", 4 * DAY);
    const actor = await getActorCtx(db, projectId, authorId);
    const before = () => performAction(db, { ticketId: t.id, expectedVersion: t.version, action: { type: "continueReview" }, actor });
    expect(await expireStaleReviews(db, now, { beforeEach: before })).toBe(0);
    expect(await statusOf(t.id)).toBe("ai_reviewing");
  });
});

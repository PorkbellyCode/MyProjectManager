import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers/db";
import { addMember, makeProject, signUp } from "./helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { comments, ticketEvents, ticketSummaries, notifications } from "@/lib/db/schema";
import { ForbiddenError } from "@/lib/access";
import {
  addComment,
  CommentDeletedError,
  deleteComment,
  editComment,
  EmptyCommentError,
} from "@/lib/comments/service";
import type { BlobStore } from "@/lib/storage/blob-store";
import { getTimeline } from "@/lib/tickets/timeline";
import { createDraft, getActorCtx, performAction, TicketNotFoundError } from "@/lib/tickets/service";
import { NO_TARGET } from "@/lib/tickets/targets";

let PID = "";
const key = (n: number) => `projects/${PID}/2026/00000000-0000-0000-0000-00000000000${n}.png`;
const img = (n: number) => `![shot](/api/files/${key(n)})`;

function fakeStore(failing = false) {
  const deleted: string[] = [];
  const store: BlobStore = {
    async put() {
      return { url: "" };
    },
    async get() {
      return null;
    },
    async delete(url) {
      if (failing) throw new Error("blob down");
      deleted.push(url);
    },
  };
  return { store, deleted };
}

describe("editComment / deleteComment (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "ed-lead@x.com", "리드");
    const dev = await signUp(auth, "ed-dev@x.com", "개발");
    const dev2 = await signUp(auth, "ed-dev2@x.com", "개발2");
    const req = await signUp(auth, "ed-req@x.com", "요청자");
    const out = await signUp(auth, "ed-out@x.com", "외부인");
    const { project, orgId } = await makeProject(db, auth, "ed-proj", lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, dev2.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    const other = await makeProject(db, auth, "ed-other", out.id);
    return { auth, orgId, project, other, lead, dev, dev2, req, out };
  }

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
    PID = w.project.id;
  });
  afterAll(async () => close());

  /** 제출된 티켓(리드 큐). */
  async function ticket(body = "원문") {
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "t", body, category: "defect", urgency: "normal" });
    return performAction(db, {
      ticketId: d.id,
      expectedVersion: d.version,
      action: { type: "submit", target: NO_TARGET },
      actor: await getActorCtx(db, w.project.id, w.req.id),
    });
  }
  const row = async (id: string) => (await db.select().from(comments).where(eq(comments.id, id)))[0];

  describe("editComment", () => {
    test("작성자는 고칠 수 있고 본문은 다듬어 저장, edited_at이 찍힌다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "처음" });
      expect(c).toMatchObject({ editedAt: null, deletedAt: null });
      const r = await editComment(db, { commentId: c.id, userId: w.dev.id, body: " 고침 " });
      expect(r.body).toBe("고침");
      expect(r.editedAt).toBeInstanceOf(Date);
      const saved = await row(c.id);
      expect(saved.body).toBe("고침");
      expect(saved.editedAt).not.toBeNull();
      expect(saved.createdAt).toEqual(c.createdAt);
    });

    test("다시 고치면 edited_at이 갱신된다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "a" });
      const a = await editComment(db, { commentId: c.id, userId: w.dev.id, body: "b" });
      await new Promise((r) => setTimeout(r, 15));
      const b = await editComment(db, { commentId: c.id, userId: w.dev.id, body: "c" });
      expect(b.editedAt!.getTime()).toBeGreaterThan(a.editedAt!.getTime());
    });

    test("남(리드 포함)의 댓글은 못 고친다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "내 글" });
      await expect(editComment(db, { commentId: c.id, userId: w.dev2.id, body: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(editComment(db, { commentId: c.id, userId: w.lead.id, body: "x" })).rejects.toBeInstanceOf(ForbiddenError);
      expect((await row(c.id)).body).toBe("내 글");
    });

    test("빈 본문(공백만)은 거부하고 본문은 그대로", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "내용" });
      await expect(editComment(db, { commentId: c.id, userId: w.dev.id, body: "  \n " })).rejects.toBeInstanceOf(EmptyCommentError);
      expect((await row(c.id)).body).toBe("내용");
    });

    test("종결된 티켓에서도 작성자는 고칠 수 있다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "기록" });
      const closed = await performAction(db, {
        ticketId: t.id,
        expectedVersion: t.version,
        action: { type: "close", reason: "wont_do", note: "x" },
        actor: await getActorCtx(db, w.project.id, w.lead.id),
      });
      expect(closed.status).toBe("closed");
      const r = await editComment(db, { commentId: c.id, userId: w.dev.id, body: "기록 정정" });
      expect(r.body).toBe("기록 정정");
    });

    test("탈퇴(멤버 아님)한 작성자, 없는 댓글은 404 에러", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev2.id, body: "곧 떠남" });
      const { member } = await import("@/lib/db/schema");
      await db.delete(member).where(eq(member.userId, w.dev2.id));
      await expect(editComment(db, { commentId: c.id, userId: w.dev2.id, body: "x" })).rejects.toBeInstanceOf(TicketNotFoundError);
      await expect(
        editComment(db, { commentId: "00000000-0000-0000-0000-000000000000", userId: w.dev.id, body: "x" }),
      ).rejects.toBeInstanceOf(TicketNotFoundError);
      await addMember(w.auth, w.orgId, w.dev2.id, "developer");
    });

    test("다른 프로젝트 멤버는 못 고친다(404)", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "비공개" });
      await expect(editComment(db, { commentId: c.id, userId: w.out.id, body: "x" })).rejects.toBeInstanceOf(TicketNotFoundError);
    });

    test("볼 수 없는 티켓(남의 초안)의 댓글은 404", async () => {
      const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "d", body: "b", category: "defect", urgency: "normal" });
      // 초안 작성자 본인의 댓글이 아닌 경우: 리드는 초안을 볼 수 없다
      const c = await addComment(db, { ticketId: d.id, authorId: w.req.id, body: "초안 메모" });
      await expect(deleteComment(db, { commentId: c.id, userId: w.lead.id }, { store: fakeStore().store })).rejects.toBeInstanceOf(TicketNotFoundError);
      expect((await row(c.id)).deletedAt).toBeNull();
    });

    test("수정은 알림·활동 이력을 만들지 않는다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "a" });
      const evBefore = (await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id))).length;
      const nBefore = (await db.select().from(notifications).where(eq(notifications.ticketId, t.id))).length;
      await editComment(db, { commentId: c.id, userId: w.dev.id, body: "b" });
      await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store: fakeStore().store });
      expect((await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id))).length).toBe(evBefore);
      expect((await db.select().from(notifications).where(eq(notifications.ticketId, t.id))).length).toBe(nBefore);
    });
  });

  describe("deleteComment", () => {
    test("작성자는 지울 수 있다: 본문 비움, deleted_at·deleted_by 기록, 작성자·작성 시각 유지", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "민감한 내용" });
      const r = await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store: fakeStore().store });
      expect(r.deletedAt).toBeInstanceOf(Date);
      const saved = await row(c.id);
      expect(saved).toMatchObject({ body: "", authorId: w.dev.id, deletedBy: w.dev.id });
      expect(saved.deletedAt).not.toBeNull();
      expect(saved.createdAt).toEqual(c.createdAt);
    });

    test("리드는 남의 댓글을 지울 수 있고 deleted_by는 리드", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "토큰 sk-123" });
      await deleteComment(db, { commentId: c.id, userId: w.lead.id }, { store: fakeStore().store });
      expect(await row(c.id)).toMatchObject({ body: "", deletedBy: w.lead.id });
    });

    test("다른 멤버(개발자·요청자)는 남의 댓글을 못 지운다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "내 글" });
      const store = fakeStore().store;
      await expect(deleteComment(db, { commentId: c.id, userId: w.dev2.id }, { store })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(deleteComment(db, { commentId: c.id, userId: w.req.id }, { store })).rejects.toBeInstanceOf(ForbiddenError);
      expect((await row(c.id)).body).toBe("내 글");
    });

    test("다른 프로젝트 리드/멤버는 못 지운다(404)", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "내 글" });
      await expect(deleteComment(db, { commentId: c.id, userId: w.out.id }, { store: fakeStore().store })).rejects.toBeInstanceOf(TicketNotFoundError);
    });

    test("탈퇴한 작성자는 지울 수 없다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev2.id, body: "x" });
      const { member } = await import("@/lib/db/schema");
      await db.delete(member).where(eq(member.userId, w.dev2.id));
      await expect(deleteComment(db, { commentId: c.id, userId: w.dev2.id }, { store: fakeStore().store })).rejects.toBeInstanceOf(TicketNotFoundError);
      await addMember(w.auth, w.orgId, w.dev2.id, "developer");
    });

    test("삭제된 댓글은 수정도 재삭제도 못 한다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "x" });
      const store = fakeStore().store;
      await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store });
      await expect(editComment(db, { commentId: c.id, userId: w.dev.id, body: "부활" })).rejects.toBeInstanceOf(CommentDeletedError);
      await expect(deleteComment(db, { commentId: c.id, userId: w.lead.id }, { store })).rejects.toBeInstanceOf(CommentDeletedError);
      expect((await row(c.id)).body).toBe("");
    });

    test("타임라인에는 editedAt·deletedAt이 실리고 삭제된 본문은 비어 있다", async () => {
      const t = await ticket();
      const a = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "고칠 글" });
      const b = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: "지울 글" });
      await editComment(db, { commentId: a.id, userId: w.dev.id, body: "고친 글" });
      await deleteComment(db, { commentId: b.id, userId: w.dev.id }, { store: fakeStore().store });
      const items = (await getTimeline(db, t.id)).filter((i) => i.kind === "comment");
      const da = items.find((i) => i.data.id === a.id)!.data;
      const dbb = items.find((i) => i.data.id === b.id)!.data;
      expect(da).toMatchObject({ body: "고친 글", deletedAt: null });
      expect(da.editedAt).toBeInstanceOf(Date);
      expect(dbb).toMatchObject({ body: "", editedAt: null });
      expect(dbb.deletedAt).toBeInstanceOf(Date);
    });
  });

  describe("첨부 이미지 정리", () => {
    test("다른 곳에서 안 쓰는 이미지는 Blob에서 지운다", async () => {
      const t = await ticket("이미지 없는 원문");
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: `보세요\n\n${img(1)}\n\n${img(2)}` });
      const { store, deleted } = fakeStore();
      await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store });
      expect(deleted.sort()).toEqual([key(1), key(2)].sort().map((k) => `/api/files/${k}`));
    });

    test("원문·다른 댓글·AI 검토 결과가 쓰는 이미지는 남긴다", async () => {
      const t = await ticket(`원문 ${img(1)}`);
      await addComment(db, { ticketId: t.id, authorId: w.lead.id, body: `다른 댓글 ${img(2)}` });
      await db.insert(ticketSummaries).values({ ticketId: t.id, markdown: `요약 ${img(3)}`, data: {}, generatedFrom: "ai" as never });
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: `${img(1)} ${img(2)} ${img(3)} ${img(4)}` });
      const { store, deleted } = fakeStore();
      await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store });
      expect(deleted).toEqual([`/api/files/${key(4)}`]);
    });

    test("이미 삭제된 다른 댓글은 '쓰는 곳'으로 치지 않는다(본문이 비어 있다)", async () => {
      const t = await ticket();
      const first = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: img(1) });
      const second = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: img(1) });
      const { store, deleted } = fakeStore();
      await deleteComment(db, { commentId: first.id, userId: w.dev.id }, { store });
      expect(deleted).toEqual([]); // second가 아직 쓴다
      await deleteComment(db, { commentId: second.id, userId: w.dev.id }, { store });
      expect(deleted).toEqual([`/api/files/${key(1)}`]);
    });

    test("다른 프로젝트 경로의 이미지는 지우지 않는다", async () => {
      const t = await ticket();
      const foreign = `projects/22222222-2222-2222-2222-222222222222/2026/00000000-0000-0000-0000-000000000009.png`;
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: `![x](/api/files/${foreign})` });
      const { store, deleted } = fakeStore();
      await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store });
      expect(deleted).toEqual([]);
    });

    test("Blob 삭제가 실패해도 댓글 삭제는 성공한다", async () => {
      const t = await ticket();
      const c = await addComment(db, { ticketId: t.id, authorId: w.dev.id, body: img(5) });
      const r = await deleteComment(db, { commentId: c.id, userId: w.dev.id }, { store: fakeStore(true).store });
      expect(r.deletedAt).toBeInstanceOf(Date);
      expect((await row(c.id)).body).toBe("");
    });
  });
});

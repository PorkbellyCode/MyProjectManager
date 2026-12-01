import { and, eq, isNull, ne } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { ForbiddenError, getMembership } from "@/lib/access";
import { aiJudgments, comments, ticketEvents, ticketReviewTurns, ticketSummaries, tickets } from "@/lib/db/schema";
import { FILE_URL_PREFIX, parseKey, type BlobStore } from "@/lib/storage/blob-store";
import { canSeeTicket } from "@/lib/tickets/visibility";
import { emitNotifications } from "@/lib/notifications/emit";
import { TicketNotFoundError } from "@/lib/tickets/service";

export class EmptyCommentError extends Error {
  constructor(message = "댓글 내용을 적어 주세요.") {
    super(message);
    this.name = "EmptyCommentError";
  }
}

/**
 * 댓글을 단다. 프로젝트 멤버만, 빈 본문은 거부. 같은 트랜잭션에서 `commented` 이벤트와 알림을 남긴다.
 * 비멤버는 없는 티켓과 같은 `TicketNotFoundError`(404). Task 9의 "같은 건으로 합류"도 이 함수를 쓴다.
 */
export async function addComment(db: Db, input: { ticketId: string; authorId: string; body: string }) {
  const body = input.body.trim();
  if (!body) throw new EmptyCommentError();
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!t) throw new TicketNotFoundError();
    const m = await getMembership(tx, t.projectId, input.authorId);
    if (!m) throw new TicketNotFoundError() // 비멤버에게는 티켓 존재를 알리지 않는다(404);
    const [comment] = await tx.insert(comments).values({ ticketId: t.id, authorId: input.authorId, body }).returning();
    const [event] = await tx
      .insert(ticketEvents)
      .values({
        ticketId: t.id,
        actorId: input.authorId,
        actorKind: "user",
        type: "commented",
        to: { commentId: comment.id },
      })
      .returning();
    await emitNotifications(tx, event, t);
    return comment;
  });
}

export class CommentDeletedError extends Error {
  constructor(message = "삭제된 댓글이에요.") {
    super(message);
    this.name = "CommentDeletedError";
  }
}

/**
 * 댓글 → 티켓 → 실제 프로젝트의 멤버십·가시성을 확인한다(URL의 projectId는 믿지 않는다).
 * 없는 댓글·비멤버·볼 수 없는 티켓은 모두 같은 `TicketNotFoundError`(404).
 */
async function loadForChange(tx: Db, commentId: string, userId: string) {
  const [c] = await tx.select().from(comments).where(eq(comments.id, commentId));
  if (!c) throw new TicketNotFoundError();
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, c.ticketId));
  if (!t) throw new TicketNotFoundError();
  const m = await getMembership(tx, t.projectId, userId);
  if (!m || !canSeeTicket(t, userId)) throw new TicketNotFoundError();
  return { c, t, role: m.role };
}

/**
 * 댓글 수정: 작성자만(종결된 티켓에서도 가능). 본문은 비울 수 없고, 삭제된 댓글은 못 고친다.
 * 알림도 활동 이력도 남기지 않는다(화면의 "(수정됨)" 표시로 충분).
 */
export async function editComment(db: Db, input: { commentId: string; userId: string; body: string }) {
  const body = input.body.trim();
  if (!body) throw new EmptyCommentError();
  return db.transaction(async (tx) => {
    const { c } = await loadForChange(tx, input.commentId, input.userId);
    if (c.authorId !== input.userId) throw new ForbiddenError("내가 쓴 댓글만 고칠 수 있어요.");
    if (c.deletedAt) throw new CommentDeletedError();
    const [row] = await tx
      .update(comments)
      .set({ body, editedAt: new Date() })
      .where(and(eq(comments.id, c.id), isNull(comments.deletedAt)))
      .returning();
    if (!row) throw new CommentDeletedError();
    return row;
  });
}

const IMAGE_REF_RE = /\/api\/files\/(projects\/[0-9a-zA-Z_-]+\/\d{4}\/[0-9a-f-]{36}\.(?:png|jpg|gif|webp))/g;

/** 마크다운 본문 속 앱 파일 경로의 키들. */
export function imageKeysIn(markdown: string): string[] {
  return [...new Set([...markdown.matchAll(IMAGE_REF_RE)].map((m) => m[1]))];
}

/** 이 티켓의 원문·다른 댓글·AI 검토 결과가 아직 쓰는 이미지 키. */
async function keysStillUsed(tx: Db, ticketId: string, exceptCommentId: string): Promise<Set<string>> {
  const [[t], others, [summary], judgments, turns] = await Promise.all([
    tx.select({ body: tickets.body }).from(tickets).where(eq(tickets.id, ticketId)),
    tx.select({ body: comments.body }).from(comments).where(and(eq(comments.ticketId, ticketId), ne(comments.id, exceptCommentId))),
    tx.select().from(ticketSummaries).where(eq(ticketSummaries.ticketId, ticketId)),
    tx.select({ output: aiJudgments.output }).from(aiJudgments).where(eq(aiJudgments.ticketId, ticketId)),
    tx.select({ payload: ticketReviewTurns.payload, response: ticketReviewTurns.response }).from(ticketReviewTurns).where(eq(ticketReviewTurns.ticketId, ticketId)),
  ]);
  const texts = [
    t?.body ?? "",
    ...others.map((o) => o.body),
    summary ? `${summary.markdown}\n${JSON.stringify(summary.data)}` : "",
    ...judgments.map((j) => JSON.stringify(j.output ?? null)),
    ...turns.map((r) => JSON.stringify([r.payload ?? null, r.response ?? null])),
  ];
  return new Set(texts.flatMap(imageKeysIn));
}

/**
 * 댓글 삭제(소프트): 작성자 또는 리드. 본문을 비우고 deleted_at·deleted_by를 남긴다(원문은 DB에 남기지 않는다).
 * 삭제된 댓글에만 있던 첨부 이미지는 Blob에서 지운다. 지우기에 실패해도 삭제는 성공으로 둔다(로그만).
 * 알림도 활동 이력도 남기지 않는다.
 */
export async function deleteComment(
  db: Db,
  input: { commentId: string; userId: string },
  deps: { store?: BlobStore } = {},
) {
  const { row, orphaned } = await db.transaction(async (tx) => {
    const { c, t, role } = await loadForChange(tx, input.commentId, input.userId);
    if (c.authorId !== input.userId && role !== "lead") throw new ForbiddenError("내가 쓴 댓글이거나 리드만 지울 수 있어요.");
    if (c.deletedAt) throw new CommentDeletedError();
    const [updated] = await tx
      .update(comments)
      .set({ body: "", deletedAt: new Date(), deletedBy: input.userId })
      .where(and(eq(comments.id, c.id), isNull(comments.deletedAt)))
      .returning();
    if (!updated) throw new CommentDeletedError();
    const used = await keysStillUsed(tx, t.id, c.id);
    const orphaned = imageKeysIn(c.body).filter((k) => parseKey(k)?.projectId === t.projectId && !used.has(k));
    return { row: updated, orphaned };
  });

  if (orphaned.length > 0) {
    try {
      const store = deps.store ?? (await (await import("@/lib/storage/blob-store")).getBlobStore());
      for (const key of orphaned) {
        try {
          await store.delete(`${FILE_URL_PREFIX}${key}`);
        } catch (e) {
          console.error("[comments] 첨부 이미지를 지우지 못했어요", key, e);
        }
      }
    } catch (e) {
      console.error("[comments] 파일 저장소를 열지 못했어요", e);
    }
  }
  return row;
}

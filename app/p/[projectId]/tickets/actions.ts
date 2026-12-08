"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { comments, tickets } from "@/lib/db/schema";
import { getSessionUser } from "@/lib/auth";
import { ForbiddenError } from "@/lib/access";
import { FeedbackInputError, clearSummaryFeedback, getSummaryFeedback, setSummaryFeedback } from "@/lib/feedback/service";
import { CommentDeletedError, EmptyCommentError, addComment, deleteComment, editComment } from "@/lib/comments/service";
import {
  AiUnavailableError,
  answerDuplicate,
  answerQuestions,
  answerResolution,
  InvalidAnswerError,
  NoOpenCardError,
  requestReview,
  submitTicket,
} from "@/lib/review/pipeline";
import { isUuid } from "@/lib/tickets/detail";
import { editTicket, TicketEditInputError } from "@/lib/tickets/edit";
import { requestRereview } from "@/lib/review/rereview";
import { kickJobs } from "@/lib/jobs/queue";
import { warmSearchService } from "@/lib/search/client";
import {
  ConflictError,
  createDraft,
  getActorCtx,
  InvalidDuplicateError,
  performAction,
  proposeWontDo,
  setUrgency,
  TicketNotFoundError,
} from "@/lib/tickets/service";
import { InvalidLinkedRefError } from "@/lib/tickets/linked-refs";
import { submittedOnly } from "@/lib/tickets/visibility";
import { searchTickets, type TicketHit } from "@/lib/tickets/list";
import { deleteNotifications, markNotificationsRead } from "@/lib/notifications/queries";
import { TransitionError, type ActorCtx } from "@/lib/tickets/state-machine";
import { InvalidTargetError } from "@/lib/tickets/targets";
import {
  addCommentSchema,
  deleteCommentSchema,
  editCommentSchema,
  type CommentResult,
  answerDuplicateSchema,
  assignSchema,
  holdSchema,
  markReadSchema,
  deleteNotificationsSchema,
  proposeWontDoSchema,
  reopenClosedSchema,
  resolveSchema,
  setUrgencySchema,
  transferSchema,
  answerQuestionsSchema,
  answerResolutionSchema,
  closeSchema,
  CONFLICT_MESSAGE,
  createTicketSchema,
  editTicketSchema,
  reopenSchema,
  submitSchema,
  versionOnlySchema,
  type ActionResult,
  type CreateTicketResult,
  type FeedbackResult,
  rateSummarySchema,
} from "./schemas";

/**
 * 요청자 화면의 서버 액션. 모두 세션으로 사용자를 정하고, 입력을 zod로 검사하고, 티켓이 이 프로젝트의 것인지 확인한다.
 * 티켓을 바꾸는 액션은 화면이 본 `expectedVersion`을 받는다. 그 사이 바뀌었으면 code "conflict"(화면은 안내 후 새로 고침).
 * 성공하면 refresh()로 현재 화면을 같은 응답에서 다시 그린다.
 */

const NOT_FOUND = "티켓을 찾을 수 없어요.";

class ActionInputError extends Error {}

function fail(err: unknown): ActionResult & { ok: false } {
  if (err instanceof ConflictError || err instanceof NoOpenCardError) {
    return { ok: false, code: "conflict", error: err instanceof ConflictError ? err.message : CONFLICT_MESSAGE };
  }
  if (err instanceof TransitionError) {
    // 상태가 이미 바뀌어 할 수 없는 동작은 충돌과 같게 다룬다(화면이 낡았다).
    if (err.code === "invalid_transition") return { ok: false, code: "conflict", error: CONFLICT_MESSAGE };
    const message = err.message.replace(/^\w+: /, "");
    return { ok: false, code: err.code === "forbidden" ? "forbidden" : "invalid", error: message };
  }
  if (err instanceof TicketNotFoundError) return { ok: false, code: "not_found", error: NOT_FOUND };
  if (err instanceof ForbiddenError) return { ok: false, code: "forbidden", error: err.message };
  if (
    err instanceof InvalidTargetError ||
    err instanceof InvalidDuplicateError ||
    err instanceof InvalidAnswerError ||
    err instanceof EmptyCommentError ||
    err instanceof CommentDeletedError ||
    err instanceof AiUnavailableError ||
    err instanceof InvalidLinkedRefError ||
    err instanceof FeedbackInputError ||
    err instanceof TicketEditInputError ||
    err instanceof ActionInputError
  ) {
    return { ok: false, code: "invalid", error: err.message };
  }
  console.error("[tickets/actions]", err);
  return { ok: false, code: "error", error: "처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요." };
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new ActionInputError(r.error.issues[0]?.message ?? "입력 값이 올바르지 않아요.");
  return r.data;
}

/** 로그인 사용자 + 프로젝트 멤버 문맥. 멤버가 아니면 없는 티켓과 같게(404) 다룬다. */
async function actorFor(projectId: string): Promise<ActorCtx> {
  const u = await getSessionUser();
  if (!u) throw new ForbiddenError("로그인이 필요해요.");
  if (!isUuid(projectId)) throw new TicketNotFoundError();
  try {
    return await getActorCtx(db, projectId, u.id);
  } catch (e) {
    if (e instanceof ForbiddenError) throw new TicketNotFoundError();
    throw e;
  }
}

/** 티켓이 이 프로젝트의 것인지 확인한다(다른 프로젝트의 id로 부르는 것을 막는다). */
async function ticketIn(projectId: string, ticketId: string) {
  if (!isUuid(ticketId)) throw new TicketNotFoundError();
  const [t] = await db.select({ id: tickets.id, projectId: tickets.projectId }).from(tickets).where(eq(tickets.id, ticketId));
  if (!t || t.projectId !== projectId) throw new TicketNotFoundError();
  return t;
}

async function run(projectId: string, ticketId: string, fn: (actor: ActorCtx) => Promise<unknown>): Promise<ActionResult> {
  try {
    const actor = await actorFor(projectId);
    await ticketIn(projectId, ticketId);
    await fn(actor);
  } catch (e) {
    return fail(e);
  }
  refresh();
  return { ok: true };
}

/**
 * 새 티켓. intent: "review"면 초안을 만들고 바로 AI 검토를 요청하고, "submit"이면 바로 제출한다.
 * 검토 요청이 실패해도(예: 그 사이 프로젝트가 AI를 못 쓰게 됨) 초안은 남고 상세 화면으로 간다.
 */
export async function createDraftAction(projectId: string, input: unknown): Promise<CreateTicketResult> {
  let ticketId: string;
  try {
    const actor = await actorFor(projectId);
    const data = parse(createTicketSchema, input);
    const t = await createDraft(db, {
      projectId,
      authorId: actor.userId!,
      title: data.title,
      body: data.body,
      category: data.category,
      urgency: data.urgency,
      target: data.target,
    });
    ticketId = t.id;
    if (data.intent === "review") {
      await requestReview(db, { ticketId: t.id, expectedVersion: t.version, actor }).catch((e) => {
        if (!(e instanceof AiUnavailableError)) throw e;
      });
    } else if (data.intent === "submit") {
      await submitTicket(db, { ticketId: t.id, expectedVersion: t.version, actor, target: data.target });
    }
  } catch (e) {
    return fail(e);
  }
  return { ok: true, ticketId };
}

export async function requestReviewAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { expectedVersion } = parse(versionOnlySchema, input);
    await requestReview(db, { ticketId, expectedVersion, actor });
  });
}

export async function answerDuplicateAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(answerDuplicateSchema, input);
    if (data.choice === "same") {
      await answerDuplicate(db, { ticketId, expectedVersion: data.expectedVersion, actor, choice: "same", ticketIdToJoin: data.ticketIdToJoin });
    } else {
      await answerDuplicate(db, { ticketId, expectedVersion: data.expectedVersion, actor, choice: "different" });
    }
  });
}

export async function answerResolutionAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(answerResolutionSchema, input);
    await answerResolution(db, { ticketId, expectedVersion: data.expectedVersion, actor, choice: data.choice });
  });
}

export async function answerQuestionsAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(answerQuestionsSchema, input);
    await answerQuestions(db, { ticketId, expectedVersion: data.expectedVersion, actor, answers: data.answers });
  });
}

export async function submitAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(submitSchema, input);
    await submitTicket(db, { ticketId, expectedVersion: data.expectedVersion, actor, target: data.target });
  });
}

export async function confirmFixedAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { expectedVersion } = parse(versionOnlySchema, input);
    await performAction(db, { ticketId, expectedVersion, actor, action: { type: "confirmFixed" } });
  });
}

export async function reopenAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(reopenSchema, input);
    await performAction(db, { ticketId, expectedVersion: data.expectedVersion, actor, action: { type: "reopen", reason: data.reason } });
  });
}

export async function closeAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(closeSchema, input);
    let duplicateOfId = data.duplicateOfId;
    if (data.reason === "duplicate" && !duplicateOfId && data.duplicateOfNumber) {
      const [origin] = await db
        .select({ id: tickets.id })
        .from(tickets)
        .where(and(eq(tickets.projectId, projectId), eq(tickets.number, data.duplicateOfNumber), submittedOnly()));
      if (!origin) throw new ActionInputError(`#${data.duplicateOfNumber} 티켓이 이 프로젝트에 없어요.`);
      duplicateOfId = origin.id;
    }
    await performAction(db, {
      ticketId,
      expectedVersion: data.expectedVersion,
      actor,
      action: { type: "close", reason: data.reason, note: data.note, duplicateOfId },
    });
  });
}

export async function addCommentAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(addCommentSchema, input);
    await addComment(db, { ticketId, authorId: actor.userId!, body: data.body });
  });
}

/** 이 티켓의 댓글인지 확인한다(다른 티켓·프로젝트의 댓글 id로 부르는 것을 막는다). 실제 권한은 서비스가 댓글→티켓→프로젝트로 다시 확인한다. */
async function commentIn(ticketId: string, commentId: string) {
  const [c] = await db.select({ ticketId: comments.ticketId }).from(comments).where(eq(comments.id, commentId));
  if (!c || c.ticketId !== ticketId) throw new TicketNotFoundError();
}

/** 댓글 고치기(작성자만). 알림·활동 이력 없음. 갱신된 댓글 요약만 돌려준다. */
export async function editCommentAction(projectId: string, ticketId: string, input: unknown): Promise<CommentResult> {
  try {
    const actor = await actorFor(projectId);
    await ticketIn(projectId, ticketId);
    const data = parse(editCommentSchema, input);
    await commentIn(ticketId, data.commentId);
    const c = await editComment(db, { commentId: data.commentId, userId: actor.userId!, body: data.body });
    refresh();
    return { ok: true, comment: { id: c.id, body: c.body, editedAt: c.editedAt, deletedAt: c.deletedAt } };
  } catch (e) {
    return fail(e);
  }
}

/** 댓글 지우기(작성자 또는 리드, 소프트 삭제). 알림·활동 이력 없음. */
export async function deleteCommentAction(projectId: string, ticketId: string, input: unknown): Promise<CommentResult> {
  try {
    const actor = await actorFor(projectId);
    await ticketIn(projectId, ticketId);
    const data = parse(deleteCommentSchema, input);
    await commentIn(ticketId, data.commentId);
    const c = await deleteComment(db, { commentId: data.commentId, userId: actor.userId! });
    refresh();
    return { ok: true, comment: { id: c.id, body: c.body, editedAt: c.editedAt, deletedAt: c.deletedAt } };
  } catch (e) {
    return fail(e);
  }
}

/** AI 검토 결과 평가(👍/👎). 티켓을 볼 수 있는 멤버만. 알림·활동 이력은 남기지 않는다. 갱신된 개수·내 평가만 돌려준다(화면은 이 값으로 바로 그린다). */
export async function rateSummaryAction(projectId: string, ticketId: string, input: unknown): Promise<FeedbackResult> {
  try {
    const actor = await actorFor(projectId);
    await ticketIn(projectId, ticketId);
    const data = parse(rateSummarySchema, input);
    await setSummaryFeedback(db, { ticketId, userId: actor.userId!, ...data });
    return { ok: true, feedback: await getSummaryFeedback(db, ticketId, actor.userId!) };
  } catch (e) {
    return fail(e);
  }
}

/** 같은 버튼을 다시 눌러 평가를 취소한다. */
export async function clearSummaryRatingAction(projectId: string, ticketId: string): Promise<FeedbackResult> {
  try {
    const actor = await actorFor(projectId);
    await ticketIn(projectId, ticketId);
    await clearSummaryFeedback(db, { ticketId, userId: actor.userId! });
    return { ok: true, feedback: await getSummaryFeedback(db, ticketId, actor.userId!) };
  } catch (e) {
    return fail(e);
  }
}

// ---------- 처리 담당(개발자·리드) 액션 ----------
// 모두 세션·멤버십을 다시 확인하고(run → actorFor), 티켓을 URL의 프로젝트로 한정하고(ticketIn), expectedVersion을 받는다.
// 허용 여부는 상태 기계(performAction)가 다시 판단한다. 화면의 버튼은 availableActions 결과일 뿐이다.

export async function acceptAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { expectedVersion } = parse(versionOnlySchema, input);
    await performAction(db, { ticketId, expectedVersion, actor, action: { type: "accept" } });
  });
}

export async function claimAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { expectedVersion } = parse(versionOnlySchema, input);
    await performAction(db, { ticketId, expectedVersion, actor, action: { type: "claim" } });
  });
}

/** 미배정 티켓의 담당을 정한다(리드·분류 권한자). */
export async function assignTargetAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(assignSchema, input);
    await performAction(db, { ticketId, expectedVersion: data.expectedVersion, actor, action: { type: "assignTarget", target: data.target } });
  });
}

export async function transferAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(transferSchema, input);
    await performAction(db, {
      ticketId,
      expectedVersion: data.expectedVersion,
      actor,
      action: { type: "transfer", target: data.target, reason: data.reason },
    });
  });
}

export async function holdAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(holdSchema, input);
    await performAction(db, { ticketId, expectedVersion: data.expectedVersion, actor, action: { type: "hold", reason: data.reason } });
  });
}

export async function resumeAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { expectedVersion } = parse(versionOnlySchema, input);
    await performAction(db, { ticketId, expectedVersion, actor, action: { type: "resume" } });
  });
}

/** 처리 완료. linkedRefs는 `pr:\d{1,7}`, `commit:<7~40 hex>`, `ticket:<uuid>`만, 최대 10개(서비스도 다시 검사한다). */
export async function resolveAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(resolveSchema, input);
    await performAction(db, {
      ticketId,
      expectedVersion: data.expectedVersion,
      actor,
      action: { type: "resolve", linkedRefs: data.linkedRefs },
    });
  });
}

/** "안 하기로 함" 제안(담당 개발자). 티켓은 그대로고 lead에게 알림이 간다. 화면이 본 뒤 바뀌었으면 충돌. */
export async function proposeWontDoAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(proposeWontDoSchema, input);
    await assertVersion(ticketId, data.expectedVersion);
    await proposeWontDo(db, { ticketId, actorId: actor.userId!, reason: data.reason });
  });
}

/** 종결된 티켓 다시 열기(lead). 사유를 남긴다. */
export async function reopenClosedAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(reopenClosedSchema, input);
    await performAction(db, { ticketId, expectedVersion: data.expectedVersion, actor, action: { type: "reopenClosed", reason: data.reason } });
  });
}

/** 긴급도 변경(작성자 또는 lead, R11). */
export async function setUrgencyAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(setUrgencySchema, input);
    await assertVersion(ticketId, data.expectedVersion);
    await setUrgency(db, { ticketId, actorId: actor.userId!, to: data.to });
  });
}

/**
 * 제출된 티켓 고치기(작성자: 제목·본문·카테고리·대상·긴급도, 리드: 대상 제외). 큐 대기·배정됨일 때만.
 * 권한·상태·버전은 서비스(editTicket)가 다시 확인한다.
 */
export async function editTicketAction(projectId: string, ticketId: string, input: unknown): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const data = parse(editTicketSchema, input);
    await editTicket(db, { ticketId, actorId: actor.userId!, expectedVersion: data.expectedVersion, patch: data.patch });
  });
}

/** "AI 다시 검토": AI 검토 결과만 지금 내용으로 다시 만든다(작성자·리드). 이미 만드는 중이면 아무것도 하지 않는다. */
export async function rereviewAction(projectId: string, ticketId: string): Promise<ActionResult> {
  return run(projectId, ticketId, async (actor) => {
    const { queued } = await requestRereview(db, { ticketId, actorId: actor.userId! });
    if (queued) kickJobs();
  });
}

async function assertVersion(ticketId: string, expectedVersion: number) {
  const [cur] = await db.select({ version: tickets.version }).from(tickets).where(eq(tickets.id, ticketId));
  if (!cur || cur.version !== expectedVersion) throw new ConflictError();
}

/** 내 알림 읽음 처리. ids가 없으면 전부. 다른 사람의 알림은 바뀌지 않는다(userId로 한정). */
export async function markNotificationsReadAction(input: unknown): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const u = await getSessionUser();
  if (!u) return { ok: false, error: "로그인이 필요해요." };
  const r = markReadSchema.safeParse(input);
  if (!r.success) return { ok: false, error: "알림 값이 올바르지 않아요." };
  const count = await markNotificationsRead(db, u.id, r.data.ids);
  return { ok: true, count };
}

/** 내 알림 삭제. ids 또는 읽은 알림 전부. 다른 사람의 알림은 지워지지 않는다(userId로 한정). */
export async function deleteNotificationsAction(input: unknown): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const u = await getSessionUser();
  if (!u) return { ok: false, error: "로그인이 필요해요." };
  const r = deleteNotificationsSchema.safeParse(input);
  if (!r.success) return { ok: false, error: "알림 값이 올바르지 않아요." };
  const count = await deleteNotifications(db, u.id, "ids" in r.data ? { ids: r.data.ids } : { readOnly: true });
  return { ok: true, count };
}

/** 명령 팔레트의 티켓 검색(이 프로젝트 멤버만). `#12`는 번호로 찾는다. 멤버가 아니면 빈 결과. */
export async function searchTicketsAction(projectId: string, query: unknown): Promise<TicketHit[]> {
  const u = await getSessionUser();
  if (!u || !isUuid(projectId) || typeof query !== "string") return [];
  try {
    return await searchTickets(db, { projectId, userId: u.id, query });
  } catch (e) {
    if (e instanceof ForbiddenError) return [];
    throw e;
  }
}

/**
 * 명령 팔레트를 열 때 검색 서비스를 미리 깨운다. 바로 응답하고 깨우기는 응답 뒤(after)에 돌리므로
 * 뒤이은 검색 액션을 붙잡지 않는다. 로그인하지 않았거나 서비스 설정이 없으면 아무것도 안 한다. 던지지 않는다.
 */
export async function warmSearchAction(): Promise<void> {
  if (!(await getSessionUser().catch(() => null))) return;
  after(() => warmSearchService());
}

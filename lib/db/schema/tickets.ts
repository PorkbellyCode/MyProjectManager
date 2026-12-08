import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { groups, projects } from "./projects";

export type TicketStatus =
  | "draft"
  | "ai_reviewing"
  | "awaiting_requester"
  | "withdrawn_ai_resolved"
  /** 답변 대기에서 3일 동안 반응이 없어 자동으로 끝남(화면: 응답 없음). */
  | "expired"
  | "queued"
  | "assigned"
  | "in_progress"
  | "on_hold"
  | "resolved"
  | "closed";
export type Urgency = "low" | "normal" | "high" | "urgent";
export type Category = "defect" | "improvement" | "feature" | "inquiry";
export type ReviewStage = "dedup" | "resolve" | "interview" | "recommend";
export type WithdrawKind = "joined_duplicate" | "already_resolved" | "expected_behavior";
export type CloseReason =
  | "resolved_confirmed"
  | "wont_do"
  | "duplicate"
  | "requester_withdrawn"
  | "other";
export type ActorKind = "user" | "ai" | "system";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * 트라이그램 검색 대상 텍스트 식. GIN 인덱스(`tickets_search_trgm_idx`)와 완전히 같은 식이어야
 * 인덱스를 타므로, 유사 티켓 검색 쿼리는 이 식을 그대로 가져다 쓴다.
 */
export const ticketSearchText = sql`(coalesce(title, '') || ' ' || coalesce(body, ''))`;

export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id),
    title: text("title").notNull(),
    /** 마크다운 */
    body: text("body").notNull().default(""),
    category: text("category").$type<Category>().notNull(),
    urgency: text("urgency").$type<Urgency>().notNull().default("normal"),
    targetGroupId: uuid("target_group_id").references(() => groups.id, { onDelete: "set null" }),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    status: text("status").$type<TicketStatus>().notNull().default("draft"),
    reviewStage: text("review_stage").$type<ReviewStage>(),
    interviewRound: integer("interview_round").notNull().default(0),
    withdrawKind: text("withdraw_kind").$type<WithdrawKind>(),
    closeReason: text("close_reason").$type<CloseReason>(),
    closeNote: text("close_note"),
    duplicateOfId: uuid("duplicate_of_id").references((): AnyPgColumn => tickets.id, {
      onDelete: "set null",
    }),
    aiAvailable: boolean("ai_available").notNull().default(false),
    /** 낙관적 동시성 제어용 */
    version: integer("version").notNull().default(0),
    /** 형태소 분석(Kiwi) 토큰을 공백으로 이은 문자열. search_vector에는 제목+본문 원문과 함께 들어간다(서비스가 꺼져 공백으로 나눈 질의도 맞도록). */
    searchTokens: text("search_tokens"),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || coalesce(nullif(search_tokens, ''), ''))`,
    ),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    /** 제출 뒤 요청자·리드가 내용(제목·본문·카테고리·대상)을 고친 마지막 시각. 상태·긴급도 변화에는 바뀌지 않는다. */
    editedAt: timestamp("edited_at"),
  },
  (t) => [
    unique("tickets_project_id_number_unique").on(t.projectId, t.number),
    index("tickets_project_status_idx").on(t.projectId, t.status),
    index("tickets_search_idx").using("gin", t.searchVector),
    index("tickets_search_trgm_idx").using(
      "gin",
      sql`(coalesce(${t.title}, '') || ' ' || coalesce(${t.body}, '')) gin_trgm_ops`,
    ),
  ],
);

export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    actorKind: text("actor_kind").$type<ActorKind>().notNull(),
    type: text("type").notNull(),
    from: jsonb("from"),
    to: jsonb("to"),
    reason: text("reason"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("ticket_events_ticket_idx").on(t.ticketId, t.createdAt)],
);

export const ticketAttachments = pgTable("ticket_attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  ticketId: uuid("ticket_id")
    .notNull()
    .references(() => tickets.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  contentType: text("content_type").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

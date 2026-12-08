import { customType, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projects } from "./projects";
import { tickets } from "./tickets";

/** 차원을 고정하지 않은 pgvector `vector`. 모델이 바뀌어도 마이그레이션이 필요 없도록 차원은 `dim` 칸에 따로 적는다. */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return "vector";
  },
  toDriver(value) {
    return `[${value.join(",")}]`;
  },
  fromDriver(value) {
    return value
      .slice(1, -1)
      .split(",")
      .filter((x) => x !== "")
      .map(Number);
  },
});

/**
 * 티켓별 임베딩. 모델이 바뀌면 `model`이 다른 행은 검색에서 제외한다.
 * ANN 인덱스는 두지 않는다(현재 규모에서는 순차 스캔으로 충분).
 */
export const ticketEmbeddings = pgTable("ticket_embeddings", {
  ticketId: uuid("ticket_id")
    .primaryKey()
    .references(() => tickets.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  model: text("model").notNull(),
  dim: integer("dim").notNull(),
  embedding: vector("embedding").notNull(),
  /** 임베딩을 만든 입력 텍스트의 해시. 같으면 다시 계산하지 않는다. */
  contentHash: text("content_hash").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

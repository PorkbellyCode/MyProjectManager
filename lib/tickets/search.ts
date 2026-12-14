import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { submittedOnly } from "./visibility";
import { ticketEmbeddings, tickets, user } from "@/lib/db/schema";
import { ticketSearchText, type CloseReason, type TicketStatus } from "@/lib/db/schema/tickets";
import { defaultSearchClient, MAX_TEXT_CHARS, type SearchClient } from "@/lib/search/client";

export type MatchedBy = "keyword" | "trigram" | "vector";

export type SimilarTicket = {
  id: string;
  number: number;
  title: string;
  status: TicketStatus;
  closeReason: CloseReason | null;
  assigneeName: string | null;
  updatedAt: Date;
  /** 티켓에 연결된 커밋·PR 참조. 현재 스키마에는 이런 칸이 없어 항상 빈 배열이다. */
  linkedRefs: string[];
  /** RRF 점수(클수록 비슷함). */
  rank: number;
  /** 어느 갈래에서 찾혔는지. 순서는 keyword → trigram → vector로 고정. */
  matchedBy: MatchedBy[];
  /** 본문 앞부분(공백 접기, 최대 EXCERPT_CHARS자). 중복 확인이 제목만으로 판단하지 않게 넘긴다. */
  excerpt: string;
};

export const EXCERPT_CHARS = 300;
const toExcerpt = (body: string) => body.replace(/\s+/g, " ").trim().slice(0, EXCERPT_CHARS);

export type HybridHit = { id: string; updatedAt: Date; score: number; matchedBy: MatchedBy[] };

/** 갈래마다 가져오는 후보 수. */
const BRANCH_LIMIT = 20;
/** RRF 상수 k. */
const RRF_K = 60;
/** trigram 갈래의 word_similarity 기준. */
const TRIGRAM_THRESHOLD = 0.3;
/**
 * trigram 갈래 질의의 최대 길이. word_similarity는 "질의의 trigram 중 티켓에 있는 비율"이라
 * 긴 질의(티켓 본문 전체)는 진짜 중복이어도 기준(0.3)을 못 넘는다. 그래서 첫 줄만, 이 길이까지만 쓴다.
 */
const TRIGRAM_QUERY_CHARS = 100;
/** keyword 갈래에 넣는 토큰 수 상한(긴 질의로 쿼리가 커지지 않게). */
const MAX_TOKENS = 64;
const MATCH_ORDER: MatchedBy[] = ["keyword", "trigram", "vector"];

type Ranked = { id: string; updatedAt: Date }[];

/** 형태소 분석이 없을 때: 공백·문장부호·기호로 나눈다. */
const splitWords = (q: string): string[] => q.split(/[\s\p{P}\p{S}]+/u).filter(Boolean);

/** keyword 갈래: 토큰마다 plainto_tsquery를 만들어 `||`(OR)로 잇는다. 사용자 텍스트를 tsquery 문법으로 끼워 넣지 않는다. */
async function keywordBranch(db: Db, scope: SQL, tokens: string[]): Promise<Ranked> {
  const uniq = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))].slice(0, MAX_TOKENS);
  if (uniq.length === 0) return [];
  const tsq = sql`(${sql.join(
    uniq.map((t) => sql`plainto_tsquery('simple', ${t}::text)`),
    sql` || `,
  )})`;
  const rank = sql`ts_rank(${tickets.searchVector}, ${tsq})`;
  return db
    .select({ id: tickets.id, updatedAt: tickets.updatedAt })
    .from(tickets)
    .where(and(scope, sql`${tickets.searchVector} @@ ${tsq}`))
    .orderBy(sql`${rank} desc`, sql`${tickets.updatedAt} desc`, tickets.id)
    .limit(BRANCH_LIMIT);
}

/**
 * trigram 갈래: 띄어쓰기·오타 차이를 잡는다.
 * GIN(gin_trgm_ops) 인덱스를 타도록 `ticketSearchText %> 질의`를 쓰고, 그 기준값을 트랜잭션 안에서만 0.3으로 낮춘다.
 */
async function trigramBranch(db: Db, scope: SQL, q: string): Promise<Ranked> {
  const sim = sql`word_similarity(${q}::text, ${ticketSearchText})`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', ${String(TRIGRAM_THRESHOLD)}, true)`);
    return tx
      .select({ id: tickets.id, updatedAt: tickets.updatedAt })
      .from(tickets)
      .where(and(scope, sql`${ticketSearchText} %> ${q}::text`, sql`${sim} > ${TRIGRAM_THRESHOLD}`))
      .orderBy(sql`${sim} desc`, sql`${tickets.updatedAt} desc`, tickets.id)
      .limit(BRANCH_LIMIT);
  });
}

/**
 * vector 갈래: 질의 임베딩과 같은 model·차원의 티켓 임베딩만 코사인 거리로 비교한다.
 * `maxDistance`가 있으면 그보다 가까운(`<`) 것만 낸다. 없으면 거리와 상관없이 가까운 순 20개.
 */
async function vectorBranch(db: Db, scope: SQL, model: string, vec: number[], maxDistance?: number): Promise<Ranked> {
  if (vec.length === 0) return [];
  const dist = sql`${ticketEmbeddings.embedding} <=> ${`[${vec.join(",")}]`}::vector`;
  return db
    .select({ id: tickets.id, updatedAt: tickets.updatedAt })
    .from(ticketEmbeddings)
    .innerJoin(tickets, eq(tickets.id, ticketEmbeddings.ticketId))
    .where(
      and(
        scope,
        eq(ticketEmbeddings.model, model),
        eq(ticketEmbeddings.dim, vec.length),
        maxDistance === undefined ? undefined : sql`${dist} < ${maxDistance}`,
      ),
    )
    .orderBy(sql`${dist} asc`, sql`${tickets.updatedAt} desc`, tickets.id)
    .limit(BRANCH_LIMIT);
}

/** RRF(k=60)로 순위 목록들을 합친다. 동점은 최근 수정 순, 그다음 id 순. */
function fuse(lists: [MatchedBy, Ranked][]): HybridHit[] {
  const hits = new Map<string, HybridHit>();
  for (const [by, list] of lists) {
    list.forEach((r, i) => {
      const hit = hits.get(r.id) ?? { id: r.id, updatedAt: r.updatedAt, score: 0, matchedBy: [] };
      hit.score += 1 / (RRF_K + i + 1);
      hit.matchedBy.push(by);
      hits.set(r.id, hit);
    });
  }
  return [...hits.values()]
    .map((h) => ({ ...h, matchedBy: MATCH_ORDER.filter((m) => h.matchedBy.includes(m)) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.updatedAt.getTime() - a.updatedAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/**
 * 하이브리드 검색의 공통 부분: keyword·trigram·vector 세 갈래를 돌려 RRF로 합친다.
 * `scope`는 `tickets` 열에 대한 조건(프로젝트·공개 범위·자기 제외 등)으로, 세 갈래 모두에 똑같이 붙는다.
 * 검색 서비스가 실패해도(null) keyword(공백 분리)·trigram 결과는 나온다.
 * keyword·vector는 질의 전체를, trigram은 질의의 첫 줄(최대 100자)을 쓴다.
 * `maxDistance`: vector 갈래의 코사인 거리 상한. 기본(undefined)은 상한 없음 — 중복 확인은 후보를 넓게 받아 에이전트가 판정한다.
 * 사람이 바로 보는 목록(명령 팔레트)은 상한을 줘서 상관없는 가까운 20개가 섞이지 않게 한다.
 */
export async function hybridTicketSearch(
  db: Db,
  scope: SQL,
  query: string,
  opts: { client: SearchClient; limit: number; useVector?: boolean; maxDistance?: number },
): Promise<HybridHit[]> {
  const q = query.trim().slice(0, MAX_TEXT_CHARS);
  if (!q) return [];
  const { client, limit, useVector = true, maxDistance } = opts;

  const keyword = (async () => {
    const analyzed = (await client.analyze([q]))?.[0];
    return keywordBranch(db, scope, analyzed && analyzed.length > 0 ? analyzed : splitWords(q));
  })();
  // 중복 확인 사전 후보의 질의는 `제목\n본문`이라 첫 줄이 곧 제목이다. 본문이 다르게 쓰인 중복도 제목으로 잡는다.
  const trigramQuery = (q.split("\n").find((l) => l.trim()) ?? q).trim().slice(0, TRIGRAM_QUERY_CHARS);
  const trigram = trigramBranch(db, scope, trigramQuery);
  const vector = (async (): Promise<Ranked> => {
    if (!useVector) return [];
    const emb = await client.embed([q], "query");
    const vec = emb?.vectors[0];
    return emb && vec ? vectorBranch(db, scope, emb.model, vec, maxDistance) : [];
  })();

  const [k, t, v] = await Promise.all([keyword, trigram, vector]);
  return fuse([
    ["keyword", k],
    ["trigram", t],
    ["vector", v],
  ]).slice(0, limit);
}

/**
 * 같은 프로젝트의 제출된 티켓(R24: 초안·검토 중·제출 없이 철회된 티켓 제외)에서 비슷한 티켓을 찾는다.
 * 형태소 키워드·글자 유사도·임베딩 세 갈래를 RRF로 합친다.
 */
export async function searchSimilarTickets(
  db: Db,
  projectId: string,
  query: string,
  excludeId?: string,
  limit = 5,
  client: SearchClient = defaultSearchClient,
): Promise<SimilarTicket[]> {
  const scope = and(eq(tickets.projectId, projectId), submittedOnly(), excludeId ? ne(tickets.id, excludeId) : undefined)!;
  const hits = await hybridTicketSearch(db, scope, query, { client, limit });
  if (hits.length === 0) return [];

  const rows = await db
    .select({
      id: tickets.id,
      number: tickets.number,
      title: tickets.title,
      status: tickets.status,
      closeReason: tickets.closeReason,
      assigneeName: user.name,
      updatedAt: tickets.updatedAt,
      body: tickets.body,
    })
    .from(tickets)
    .leftJoin(user, eq(user.id, tickets.assigneeId))
    .where(
      inArray(
        tickets.id,
        hits.map((h) => h.id),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return hits.flatMap((h) => {
    const r = byId.get(h.id);
    if (!r) return [];
    const { body, ...rest } = r;
    return [{ ...rest, linkedRefs: [], rank: h.score, matchedBy: h.matchedBy, excerpt: toExcerpt(body ?? "") }];
  });
}

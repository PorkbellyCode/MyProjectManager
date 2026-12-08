import { and, desc, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/lib/db";
import { groups, tickets, user } from "@/lib/db/schema";
import type { Category, TicketStatus, Urgency } from "@/lib/db/schema/tickets";
import type { MemberRole } from "@/lib/auth-roles";
import { ForbiddenError } from "@/lib/access";
import { getActorCtx } from "./service";
import type { ActorCtx } from "./state-machine";
import { loadDirectory, type TargetOptions } from "./detail";
import { AI_STATUSES, ASSIGNEE_NONE, defaultView, GROUP_MINE, GROUP_NONE, LIST_CAP, viewsFor, type TicketBadge, type TicketView } from "./views";
import { submittedOnly, visibleTo } from "./visibility";
import { hybridTicketSearch } from "./search";
import { defaultSearchClient, type SearchClient } from "@/lib/search/client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DONE: TicketStatus[] = ["closed"];
const TODO: TicketStatus[] = ["assigned", "in_progress", "on_hold"];

export type TicketRow = {
  id: string;
  number: number;
  title: string;
  category: Category;
  urgency: Urgency;
  status: TicketStatus;
  authorName: string;
  /** 담당자 이름(없으면 null). */
  assigneeName: string | null;
  /** 담당 그룹 이름(없으면 null). */
  groupName: string | null;
  /** 내 티켓 탭의 배지. 다른 탭이거나 해당 없으면 null. */
  badge: TicketBadge | null;
  /** 등록(작성)한 시각. 목록의 "등록일" 열. */
  createdAt: Date;
  updatedAt: Date;
};

export type TicketList = {
  role: MemberRole;
  view: TicketView;
  views: TicketView[];
  /** 뷰별 전체 개수(필터와 무관). */
  counts: Partial<Record<TicketView, number>>;
  rows: TicketRow[];
  /** 필터를 건 전체 개수(rows는 LIST_CAP까지). */
  total: number;
  /** 필터 드롭다운용: 그룹(그룹원 포함)과 프로젝트 멤버 전체(요청자 포함). */
  directory: TargetOptions;
  /** 내가 속한 그룹 id(그룹 필터 "내 그룹"). */
  myGroupIds: string[];
};

export type ListInput = {
  projectId: string;
  userId: string;
  view?: TicketView | null;
  urgency?: readonly Urgency[];
  status?: readonly TicketStatus[];
  /** 그룹 id, "mine"(내 그룹), "none"(미배정). 여러 개면 OR. */
  group?: readonly string[];
  /** 사람 id 또는 "none"(담당자 없음, 그룹 큐 포함). */
  assignee?: string | null;
  requester?: string | null;
};

/** 뷰 조건. 모든 뷰·개수에 visibleTo(나)를 한 번 더 건다(남의 작성 중 티켓은 어디에도 없다). */
function viewWhere(view: TicketView, me: string, hasStatusFilter: boolean): SQL | undefined {
  switch (view) {
    case "mine":
      // 나에게 배정됐거나 내가 보낸(제출된) 티켓. 상태 필터가 없으면 종결은 뺀다.
      return and(
        or(eq(tickets.assigneeId, me), eq(tickets.authorId, me)),
        submittedOnly(),
        hasStatusFilter ? undefined : notInArray(tickets.status, DONE),
      );
    case "all":
      return submittedOnly();
    case "ai":
      return inArray(tickets.status, [...AI_STATUSES]);
  }
}

/** 그룹 필터: 고른 값 중 하나라도 맞으면(OR). 알 수 없는 값은 아무것도 맞지 않는다. */
function groupWhere(values: readonly string[], a: ActorCtx): SQL | undefined {
  if (values.length === 0) return undefined;
  const ids = new Set<string>();
  let none = false;
  for (const v of values) {
    if (v === GROUP_MINE) a.groupIds.forEach((g) => ids.add(g));
    else if (v === GROUP_NONE) none = true;
    else if (UUID_RE.test(v)) ids.add(v);
  }
  const parts = [ids.size ? inArray(tickets.targetGroupId, [...ids]) : undefined, none ? and(isNull(tickets.targetGroupId), isNull(tickets.assigneeId)) : undefined].filter(
    (x): x is SQL => x !== undefined,
  );
  return parts.length ? or(...parts) : sql`false`;
}

const urgencyRank = sql<number>`case ${tickets.urgency} when 'urgent' then 4 when 'high' then 3 when 'normal' then 2 else 1 end`;

/** 내 티켓 배지(SQL). 할 일이 확인 필요·요청보다 먼저다. */
const badgeSql = (me: string) =>
  sql<TicketBadge | null>`case
    when ${tickets.assigneeId} = ${me} and ${tickets.status} in (${sql.join(TODO.map((s) => sql`${s}`), sql`, `)}) then 'todo'
    when ${tickets.authorId} = ${me} and ${tickets.status} = 'resolved' then 'confirm'
    when ${tickets.authorId} = ${me} and ${tickets.status} <> 'closed' then 'request'
  end`;

/**
 * 티켓 목록(서버 필터). 멤버가 아니면 ForbiddenError. 모르는 뷰면 기본 뷰(내 티켓).
 * 정렬: (내 티켓) 할 일·확인 필요 먼저 → 긴급도 높은 순 → 최근 바뀐 순. 최대 LIST_CAP(100)건, total로 전체 개수를 알린다.
 */
export async function listTickets(db: Db, input: ListInput): Promise<TicketList> {
  if (!UUID_RE.test(input.projectId)) throw new ForbiddenError("이 프로젝트의 멤버가 아니에요.");
  const actor = await getActorCtx(db, input.projectId, input.userId);
  const me = actor.userId!;
  const role = actor.role as MemberRole;
  const views = viewsFor();
  const view = input.view && views.includes(input.view) ? input.view : defaultView();
  const urgency = [...(input.urgency ?? [])];
  const status = [...(input.status ?? [])];

  const filters = and(
    eq(tickets.projectId, input.projectId),
    visibleTo(me),
    viewWhere(view, me, status.length > 0),
    urgency.length ? inArray(tickets.urgency, urgency) : undefined,
    status.length ? inArray(tickets.status, status) : undefined,
    groupWhere(input.group ?? [], actor),
    input.assignee === ASSIGNEE_NONE ? isNull(tickets.assigneeId) : input.assignee ? eq(tickets.assigneeId, input.assignee) : undefined,
    input.requester ? eq(tickets.authorId, input.requester) : undefined,
  );
  // 탭 뱃지 개수는 필터와 상관없는 뷰 전체 개수다. 필터를 걸면 화면이 "N건 중 M건"으로 보여 준다.
  const unfiltered = (v: TicketView) => and(eq(tickets.projectId, input.projectId), visibleTo(me), viewWhere(v, me, false));

  const assignee = alias(user, "assignee");
  const author = alias(user, "author");
  const badge = badgeSql(me);
  const badgeRank = sql<number>`case ${badge} when 'todo' then 0 when 'confirm' then 0 else 1 end`;

  const [rows, countRows, directory] = await Promise.all([
    db
      .select({
        id: tickets.id,
        number: tickets.number,
        title: tickets.title,
        category: tickets.category,
        urgency: tickets.urgency,
        status: tickets.status,
        groupName: groups.name,
        assigneeName: assignee.name,
        authorName: author.name,
        badge,
        createdAt: tickets.createdAt,
        updatedAt: tickets.updatedAt,
        total: sql<number>`count(*) over()`,
      })
      .from(tickets)
      .leftJoin(groups, eq(groups.id, tickets.targetGroupId))
      .leftJoin(assignee, eq(assignee.id, tickets.assigneeId))
      .innerJoin(author, eq(author.id, tickets.authorId))
      .where(filters)
      .orderBy(...(view === "mine" ? [badgeRank] : []), desc(urgencyRank), desc(tickets.updatedAt), desc(tickets.number))
      .limit(LIST_CAP),
    Promise.all(
      views.map(async (v) => {
        const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(tickets).where(unfiltered(v));
        return [v, Number(r?.n ?? 0)] as const;
      }),
    ),
    loadDirectory(db, input.projectId),
  ]);

  return {
    role,
    view,
    views,
    counts: Object.fromEntries(countRows),
    total: rows.length ? Number(rows[0].total) : 0,
    directory,
    myGroupIds: actor.groupIds,
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      category: r.category,
      urgency: r.urgency,
      status: r.status,
      authorName: r.authorName,
      assigneeName: r.assigneeName,
      groupName: r.groupName,
      badge: view === "mine" ? (r.badge ?? null) : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
  };
}

export type TicketHit = { id: string; number: number; title: string; status: TicketStatus };

/**
 * 명령 팔레트 검색의 임베딩 거리 상한(코사인 거리 = 1 − 코사인 유사도, `<` 비교).
 * 상한이 없으면 vector 갈래가 늘 가장 가까운 20개를 내 상관없는 티켓이 섞인다.
 * e5-small(int8) 거리는 좁은 구간에 몰린다. 평가 세트(services/search/eval/tickets.json, 19건)로 잰 값(RESULTS.md "팔레트 거리 기준"):
 * - 제목 질의: 같은 그룹 0.054~0.159, 다른 그룹 중앙값 0.151 → 0.15에서 같은 그룹 11/12 유지, 다른 그룹 51% 제거
 * - 두 어절 짧은 질의: 같은 그룹 0.099~0.174, 다른 그룹 중앙값 0.184 → 같은 그룹 8/12 유지, 다른 그룹 88% 제거
 * 글자가 같은 건은 형태소·글자 유사도 갈래가 따로 잡으므로, 임베딩은 "가까운 것만" 보태는 쪽으로 잡았다.
 */
export const PALETTE_MAX_DISTANCE = 0.15;
/** 임베딩 갈래를 쓰는 최소 질의 길이(글자 수, 한글 한 글자 = 1). 짧은 질의의 임베딩은 뜻이 흐려 잡음이 많다. */
export const PALETTE_VECTOR_MIN_CHARS = 4;

/**
 * 명령 팔레트 검색. 멤버만(아니면 ForbiddenError). 다른 사람의 제출 전(작성 중) 티켓은 나오지 않는다.
 * - `#12`나 `12`는 번호로.
 * - 그 밖은 제목에 질의가 그대로 든 티켓(최근 수정 순)을 맨 위에, 그 아래 하이브리드 검색(형태소·글자 유사도·임베딩 RRF) 순위.
 * - 임베딩은 질의가 4글자 이상일 때만, 거리 상한 `PALETTE_MAX_DISTANCE`. 검색 서비스가 느리거나(2초) 실패하면 글자 검색만 쓴다.
 */
export async function searchTickets(
  db: Db,
  input: { projectId: string; userId: string; query: string; limit?: number; client?: SearchClient },
): Promise<TicketHit[]> {
  if (!UUID_RE.test(input.projectId)) throw new ForbiddenError("이 프로젝트의 멤버가 아니에요.");
  await getActorCtx(db, input.projectId, input.userId);
  const q = input.query.trim().slice(0, 200);
  if (!q) return [];
  const limit = input.limit ?? 8;
  const scope = and(eq(tickets.projectId, input.projectId), visibleTo(input.userId))!;
  const cols = { id: tickets.id, number: tickets.number, title: tickets.title, status: tickets.status };

  const num = q.match(/^#?(\d{1,9})$/);
  if (num) {
    return db
      .select(cols)
      .from(tickets)
      .where(and(scope, eq(tickets.number, Number(num[1]))))
      .limit(1);
  }

  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [titleHits, hybrid] = await Promise.all([
    db.select(cols).from(tickets).where(and(scope, ilike(tickets.title, like))).orderBy(desc(tickets.updatedAt), tickets.id).limit(limit),
    hybridTicketSearch(db, scope, q, {
      client: input.client ?? defaultSearchClient,
      // 제목 포함 티켓과 겹치는 만큼 모자라지 않게 넉넉히 받는다.
      limit: limit * 2,
      useVector: [...q].length >= PALETTE_VECTOR_MIN_CHARS,
      maxDistance: PALETTE_MAX_DISTANCE,
    }),
  ]);

  const seen = new Set(titleHits.map((h) => h.id));
  const rest = hybrid.filter((h) => !seen.has(h.id)).map((h) => h.id);
  if (titleHits.length >= limit || rest.length === 0) return titleHits.slice(0, limit);
  const want = rest.slice(0, limit - titleHits.length);
  const rows = await db.select(cols).from(tickets).where(and(scope, inArray(tickets.id, want)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return [...titleHits, ...want.flatMap((id) => byId.get(id) ?? [])];
}

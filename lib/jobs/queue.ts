import { after } from "next/server";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { redactSecrets } from "@/lib/ai/redact";
import { jobs, type JobKind } from "@/lib/db/schema";

export type Handler = (payload: unknown, db: Db) => Promise<void>;
export type Handlers = Partial<Record<JobKind, Handler>>;

export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = 30_000;
const STALE_MS = 5 * 60_000;

/** 5분 넘게 running인 작업(프로세스 중단/서버리스 시간 초과)을 실패 1회로 되돌린다. */
async function reclaimStale(db: Db): Promise<void> {
  await db
    .update(jobs)
    .set({
      attempts: sql`${jobs.attempts} + 1`,
      lastError: "stale: running > 5m",
      status: sql`case when ${jobs.attempts} + 1 < ${MAX_ATTEMPTS} then 'pending' else 'failed' end`,
      runAfter: sql`case when ${jobs.attempts} + 1 < ${MAX_ATTEMPTS} then now() + (${jobs.attempts} + 1) * interval '30 seconds' else ${jobs.runAfter} end`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(jobs.status, "running"), lte(jobs.updatedAt, sql`now() - ${STALE_MS / 1000} * interval '1 second'`)));
}

export async function enqueue(db: Db, kind: JobKind, payload: unknown): Promise<string> {
  const [row] = await db.insert(jobs).values({ kind, payload }).returning({ id: jobs.id });
  return row.id;
}

export const HANDLER_TIMEOUT_MS = 120_000;

function withTimeout(run: () => Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout: ${ms / 1000}s`)), ms);
  });
  return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
}

/**
 * 실행할 작업을 `FOR UPDATE SKIP LOCKED`로 집어 `running`으로 표시하고 커밋한 뒤,
 * 트랜잭션 밖에서 핸들러를 실행한다(핸들러당 제한 시간 있음). 처리한 작업 수를 돌려준다.
 * 최종 상태 갱신은 `running` + claim 시점의 attempts일 때만 적용한다(그 사이 회수됐으면 건드리지 않는다).
 */
export async function runPending(
  db: Db,
  handlers: Handlers,
  limit = 5,
  opts: { timeoutMs?: number } = {},
): Promise<number> {
  const timeoutMs = opts.timeoutMs ?? HANDLER_TIMEOUT_MS;
  await reclaimStale(db);
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.status, "pending"), lte(jobs.runAfter, sql`now()`)))
      // 색인(ticket.index)은 다른 종류(검토·정리본·레포 분석) 뒤로 미룬다. "검색 색인 다시 만들기"로 수백 건이 쌓여도
      // 뒤에 들어온 AI 검토가 그 밑에 깔리지 않게 한다(false < true).
      .orderBy(sql`${jobs.kind} = 'ticket.index'`, asc(jobs.createdAt), asc(jobs.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    for (const row of rows) {
      await tx.update(jobs).set({ status: "running", updatedAt: sql`now()` }).where(eq(jobs.id, row.id));
    }
    return rows;
  });

  // claim 시점의 상태와 같을 때만 최종 갱신한다. 0행이면 이미 회수·재실행된 작업이므로 아무것도 하지 않는다.
  const stillMine = (job: (typeof claimed)[number]) =>
    and(eq(jobs.id, job.id), eq(jobs.status, "running"), eq(jobs.attempts, job.attempts));

  for (const job of claimed) {
    const handler = handlers[job.kind];
    if (!handler) {
      await db
        .update(jobs)
        .set({ status: "failed", lastError: `no handler: ${job.kind}`, updatedAt: sql`now()` })
        .where(stillMine(job));
      continue;
    }
    // 배치 안에서 기다린 시간이 stale 판정에 들어가지 않도록 시작 직전에 updatedAt을 갱신한다.
    // 0행이면 기다리는 사이 다른 러너가 회수·재실행한 작업이므로 핸들러를 실행하지 않는다.
    const touched = await db
      .update(jobs)
      .set({ updatedAt: sql`now()` })
      .where(stillMine(job))
      .returning({ id: jobs.id });
    if (touched.length === 0) continue;
    let error: string | undefined;
    try {
      await withTimeout(() => handler(job.payload, db), timeoutMs);
    } catch (e) {
      error = redactSecrets(e instanceof Error ? e.message : String(e));
    }
    if (error === undefined) {
      await db.update(jobs).set({ status: "done", updatedAt: sql`now()` }).where(stillMine(job));
      continue;
    }
    const attempts = job.attempts + 1;
    await db
      .update(jobs)
      .set(
        attempts < MAX_ATTEMPTS
          ? {
              status: "pending",
              attempts,
              lastError: error,
              runAfter: sql`now() + ${attempts * BACKOFF_MS / 1000} * interval '1 second'`,
              updatedAt: sql`now()`,
            }
          : { status: "failed", attempts, lastError: error, updatedAt: sql`now()` },
      )
      .where(stillMine(job));
  }
  return claimed.length;
}

/**
 * 한 번 깨울 때 큐를 비우는 데 쓰는 시간 예산. 예산이 남아 있을 때만 다음 배치를 집으므로
 * 실제 실행 시간은 예산 + 마지막 배치(보통 색인 몇 초, 최악은 핸들러 제한 시간) 정도다.
 * Vercel 함수 기본 최대 실행 시간(300초) 안에 들어오도록 짧게 잡는다.
 */
export const DRAIN_BUDGET_MS = 50_000;

/**
 * 실행할 작업이 없을 때까지(또는 시간 예산이 다 될 때까지) `runPending`을 되풀이한다. 처리한 작업 수를 돌려준다.
 * - 처리 중에 새로 생긴 작업(정리본 저장 → 색인)도 같은 실행에서 이어서 처리한다.
 * - 실패한 작업은 `runAfter`가 미래로 밀리므로 다시 집지 않는다. 재시도는 그 시각 이후의 다음 깨우기·크론 몫이다
 *   (모든 작업 종류가 같다).
 */
export async function drainJobs(
  db: Db,
  handlers: Handlers,
  opts: { budgetMs?: number; now?: () => number } = {},
): Promise<number> {
  const now = opts.now ?? Date.now;
  const budgetMs = opts.budgetMs ?? DRAIN_BUDGET_MS;
  const started = now();
  let total = 0;
  while (now() - started < budgetMs) {
    const n = await runPending(db, handlers);
    total += n;
    if (n === 0) break;
  }
  return total;
}

/** 응답이 끝난 뒤 작업 큐를 비운다(시간 예산 안에서). 크론(하루 한 번)이 못 미친 부분을 즉시 처리하는 용도. */
export function kickJobs(): void {
  after(async () => {
    const [{ db }, { handlers }] = await Promise.all([import("@/lib/db"), import("./handlers")]);
    await drainJobs(db, handlers);
  });
}

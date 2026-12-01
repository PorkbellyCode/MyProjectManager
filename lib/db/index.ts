import { drizzle as drizzleNode } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool as PgPool } from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { env } from "@/lib/env";
import * as schema from "./schema";

export type Schema = typeof schema;

/**
 * 실제 드라이버(node-postgres, neon-serverless)와 PGlite 테스트 DB가
 * 모두 만족하는 공통 타입. 서비스 함수는 `db: Db`를 받는다.
 */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export function isLocalUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function createDb(): Db {
  const url = env.DATABASE_URL;
  if (isLocalUrl(url)) {
    return drizzleNode(new PgPool({ connectionString: url }), { schema });
  }
  // Vercel Fluid는 인스턴스를 살려 두고 요청끼리 전역 풀을 함께 쓴다. 쉬는 사이 DB 쪽에서 끊긴 연결을
  // 다시 꺼내 쓰면 첫 쿼리가 ECONNRESET으로 실패하므로, 쉬는 연결은 빨리 닫고(idleTimeout)
  // 함수가 멈추기 전에 풀을 정리하게 attachDatabasePool에 맡긴다(Neon·Vercel 권장 방식: pg TCP 풀).
  const pool = new PgPool({ connectionString: url, idleTimeoutMillis: 5_000 });
  // 쉬는 연결이 끊기면 풀이 error를 낸다. 처리하지 않으면 프로세스가 죽으므로 기록만 한다.
  pool.on("error", (err) => {
    console.error("[db] 쉬던 연결이 끊겼어요", (err as NodeJS.ErrnoException).code ?? err.name);
  });
  if (process.env.VERCEL) attachDatabasePool(pool);
  return drizzleNode(pool, { schema });
}

// import 시점이 아니라 처음 쓸 때 연결 객체를 만든다(빌드/테스트에서 연결 부작용 방지).
let cached: Db | undefined;
export const db: Db = new Proxy({} as Db, {
  get(_t, prop) {
    cached ??= createDb();
    const value = Reflect.get(cached, prop, cached);
    return typeof value === "function" ? value.bind(cached) : value;
  },
});

import { connection } from "next/server";
import { env } from "@/lib/env";
import { db } from "@/lib/db";
import { handlers } from "@/lib/jobs/handlers";
import { drainJobs } from "@/lib/jobs/queue";
import { expireStaleReviews } from "@/lib/review/expire";

// Vercel cron은 GET으로 호출하고 `Authorization: Bearer ${CRON_SECRET}`을 붙인다.
export async function GET(req: Request): Promise<Response> {
  // cacheComponents: 요청 시점에만 실행되도록 보장한다(프리렌더/캐시 금지).
  await connection();
  if (req.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // 답변 대기 3일 무응답 티켓을 먼저 끝낸다(하루 한 번 도는 이 작업에 얹는다).
  const expired = await expireStaleReviews(db, new Date());
  // 하루 한 번이라 5건만 돌고 끝내지 않고 시간 예산 안에서 큐를 비운다(재시도 대기 중인 작업 포함).
  const processed = await drainJobs(db, handlers);
  return Response.json({ processed, expired });
}

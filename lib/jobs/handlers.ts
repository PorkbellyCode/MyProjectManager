import { z } from "zod";
import type { Handler } from "./queue";
import type { JobKind } from "@/lib/db/schema";
import { analyzeRepo } from "@/lib/agents/repo-analyst";
import { runReviewStage } from "@/lib/review/pipeline";
import { summarizeTicket } from "@/lib/review/summary";
import { runIndexJob } from "@/lib/search/index-ticket";

const repoAnalyzePayload = z.object({ projectId: z.string().uuid() });

const reviewStagePayload = z.object({
  ticketId: z.string().uuid(),
  stage: z.enum(["dedup", "resolve", "interview", "recommend"]),
  version: z.number().int(),
});

const summarizePayload = z.object({ ticketId: z.string().uuid(), version: z.number().int().optional(), force: z.boolean().optional() });

// 작업 종류별 핸들러 레지스트리.
export const handlers: Partial<Record<JobKind, Handler>> = {
  "repo.analyze": async (payload, db) => {
    const { projectId } = repoAnalyzePayload.parse(payload);
    await analyzeRepo(db, projectId);
  },
  "ticket.reviewStage": async (payload, db) => {
    await runReviewStage(db, reviewStagePayload.parse(payload));
  },
  "ticket.summarize": async (payload, db) => {
    const { ticketId, force } = summarizePayload.parse(payload);
    await summarizeTicket(db, ticketId, {}, { force });
  },
  // 검색 색인. 서비스 미설정이면 바로 끝내고, 설정했는데 실패하면 던져 재시도한다(runIndexJob 참고).
  "ticket.index": async (payload, db) => {
    await runIndexJob(db, payload);
  },
  // 인터뷰 없이 제출한 티켓은 AI 검토를 하지 않는다. 예전에 쌓인 작업이 남아 있을 수 있어 종류만 유지한다.
  "ticket.silentReview": async () => {},
};

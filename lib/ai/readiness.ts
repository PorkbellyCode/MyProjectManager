import type { Db } from "@/lib/db";
import type { AiProvider } from "@/lib/db/schema";
import { getActiveProfile, type AgentRole } from "@/lib/agents/profiles";
import { listAiKeys } from "./keys";
import { MissingAiKeyError } from "./registry";

export type AiTask = "ticketReview" | "repoAnalysis";
export type Readiness = { ok: boolean; missing: AiProvider[] };

const ROLES_BY_TASK: Record<AiTask, AgentRole[]> = {
  ticketReview: ["resolver", "lead", "recommender", "summarizer"],
  repoAnalysis: ["repo"],
};

/** 작업별로 활성 프로필이 쓰는 제공자 중 키가 없는 것을 알려 준다. 키 평문은 읽지 않는다. */
export async function getAiReadiness(db: Db, projectId: string): Promise<Record<AiTask, Readiness>> {
  const have = new Set((await listAiKeys(db, projectId)).map((k) => k.provider));
  const result = {} as Record<AiTask, Readiness>;
  for (const task of Object.keys(ROLES_BY_TASK) as AiTask[]) {
    const needed = new Set<AiProvider>();
    for (const role of ROLES_BY_TASK[task]) {
      const { modelId } = await getActiveProfile(db, projectId, role);
      needed.add(modelId.split(":")[0] as AiProvider);
    }
    const missing = [...needed].filter((p) => !have.has(p)).sort();
    result[task] = { ok: missing.length === 0, missing };
  }
  return result;
}

export async function requireAiReady(db: Db, projectId: string, task: AiTask): Promise<void> {
  const { ok, missing } = (await getAiReadiness(db, projectId))[task];
  if (!ok) throw new MissingAiKeyError(missing[0]);
}

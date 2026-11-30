import type { Db } from "@/lib/db";
import type { AiProvider } from "@/lib/db/schema";
import { getActiveProfile, MissingProfileError, type AgentRole } from "@/lib/agents/profiles";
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
    let profilesOk = true;
    for (const role of ROLES_BY_TASK[task]) {
      // 활성 프로필이 없으면(아직 만들어지지 않은 프로젝트) 예외 대신 "준비 안 됨"으로 본다.
      const profile = await getActiveProfile(db, projectId, role).catch((e: unknown) => {
        if (e instanceof MissingProfileError) return null;
        throw e;
      });
      if (!profile) {
        profilesOk = false;
        continue;
      }
      needed.add(profile.modelId.split(":")[0] as AiProvider);
    }
    const missing = [...needed].filter((p) => !have.has(p)).sort();
    result[task] = { ok: profilesOk && missing.length === 0, missing };
  }
  return result;
}

export async function requireAiReady(db: Db, projectId: string, task: AiTask): Promise<void> {
  const { ok, missing } = (await getAiReadiness(db, projectId))[task];
  if (ok) return;
  if (missing.length === 0) throw new Error("에이전트 프로필이 없어 AI를 쓸 수 없어요.");
  throw new MissingAiKeyError(missing[0]);
}

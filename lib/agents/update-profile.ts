import type { Db } from "@/lib/db";
import type { AiProvider } from "@/lib/db/schema";
import { isAllowedModel } from "@/lib/ai/models";
import { listAiKeys } from "@/lib/ai/keys";
import { providerAiTokens } from "@/lib/theme/accent";
import { getActiveProfile, saveProfileVersion, type AgentProfile, type AgentRole } from "./profiles";

/** 화면에 그대로 보이는 고정 문구만 담는다. */
export class AgentProfileRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentProfileRuleError";
  }
}

export type UpdateAgentProfileInput = {
  projectId: string;
  role: AgentRole;
  instructions: string;
  /** 없으면 현재 모델을 유지한다. 있으면 정해진 목록 안이고 그 제공자 키가 등록돼 있어야 한다. */
  modelId?: string;
  editorId: string;
};

/**
 * 지시사항·모델을 한 번에 새 버전 1개로 저장한다. 도구·최대 단계는 현재 값을 잇는다.
 * 바뀐 게 없으면 새 버전을 만들지 않는다.
 */
export async function updateAgentProfile(db: Db, input: UpdateAgentProfileInput): Promise<{ changed: boolean; profile: AgentProfile }> {
  const cur = await getActiveProfile(db, input.projectId, input.role);
  const instructions = input.instructions.trim();
  const modelId = input.modelId ?? cur.modelId;

  if (modelId !== cur.modelId) {
    if (!isAllowedModel(modelId)) throw new AgentProfileRuleError("고를 수 없는 모델이에요.");
    const provider = modelId.split(":")[0] as AiProvider;
    const keyed = (await listAiKeys(db, input.projectId)).some((k) => k.provider === provider);
    if (!keyed) throw new AgentProfileRuleError(`${providerAiTokens(provider).name} API 키를 먼저 등록해 주세요.`);
  }

  if (instructions === cur.instructions.trim() && modelId === cur.modelId) return { changed: false, profile: cur };

  const profile = await saveProfileVersion(db, {
    projectId: input.projectId,
    role: input.role,
    instructions,
    toolNames: cur.toolNames,
    modelId,
    maxSteps: cur.maxSteps,
    editorId: input.editorId,
  });
  return { changed: true, profile };
}

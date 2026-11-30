import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { Db } from "@/lib/db";
import type { AiProvider } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { getDecryptedAiKey } from "./keys";
import { createFakeModel } from "./fake";

// 제공자 SDK(@ai-sdk/*)는 이 파일에서만 import한다. 키는 프로젝트별 저장소(keys.ts)에서만 읽는다.

export class MissingAiKeyError extends Error {
  constructor(public readonly provider: AiProvider) {
    super("AI API 키가 없어 진행하지 못했어요.");
    this.name = "MissingAiKeyError";
  }
}

const PROVIDERS: readonly AiProvider[] = ["anthropic", "openai", "google"];

/** `"<provider>:<model>"` → LanguageModel. MPM_FAKE_AI=1이면 가짜 모델을 돌려준다. 키는 이 프로젝트 것만 쓴다. */
export async function getModel(db: Db, projectId: string, modelId: string): Promise<LanguageModel> {
  if (env.MPM_FAKE_AI === "1") return createFakeModel(modelId);
  const sep = modelId.indexOf(":");
  const provider = modelId.slice(0, sep);
  const name = modelId.slice(sep + 1);
  if (sep < 0 || !PROVIDERS.includes(provider as AiProvider)) throw new Error(`알 수 없는 모델 제공자예요: ${modelId}`);
  const apiKey = await getDecryptedAiKey(db, projectId, provider as AiProvider);
  if (!apiKey) throw new MissingAiKeyError(provider as AiProvider);
  switch (provider as AiProvider) {
    case "anthropic":
      return createAnthropic({ apiKey }).languageModel(name);
    case "openai":
      return createOpenAI({ apiKey }).languageModel(name);
    case "google":
      return createGoogleGenerativeAI({ apiKey }).languageModel(name);
  }
}

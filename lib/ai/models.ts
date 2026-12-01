import type { AgentRole } from "@/lib/db/schema/ai";
import type { AiProvider } from "@/lib/db/schema/projects";

export type { AgentRole };

/**
 * 제공자별 소형/중형 모델 ID. 모델 ID는 이 파일에만 둔다.
 * 출처: 설치된 패키지의 모델 ID 타입 정의(2026-11-25 기준).
 *  - @ai-sdk/anthropic 4.0.108: claude-haiku-5-5, claude-sonnet-5-5
 *  - @ai-sdk/openai 4.0.123: gpt-5.4-mini, gpt-5.5
 *  - @ai-sdk/google 4.0.126: gemini-3.5-flash-lite, gemini-3.5-flash
 * 1차 모델 급은 고정: 해소 검사(resolver) = small, 나머지 = mid.
 */
export const MODEL_DEFAULTS: Record<AiProvider, { small: string; mid: string }> = {
  anthropic: { small: "claude-haiku-5-5", mid: "claude-sonnet-5-5" },
  openai: { small: "gpt-5.4-mini", mid: "gpt-5.5" },
  google: { small: "gemini-3.5-flash-lite", mid: "gemini-3.5-flash" },
};

/** `"<provider>:<model>"` 형식의 기본 모델 ID. */
export function defaultModelFor(provider: AiProvider, role: AgentRole): string {
  const tier = role === "resolver" ? "small" : "mid";
  return `${provider}:${MODEL_DEFAULTS[provider][tier]}`;
}

export type ModelChoice = { provider: AiProvider; id: string; label: string; description: string };

/** 화면에서 고를 수 있는 모델의 전체 목록(정해진 목록만 선택 가능). 제공자 순서 = 화면 순서. */
export const MODEL_CHOICES: readonly ModelChoice[] = [
  { provider: "anthropic", id: "claude-haiku-5-5", label: "Claude Haiku 5.5", description: "빠름·저렴" },
  { provider: "anthropic", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", description: "균형" },
  { provider: "anthropic", id: "claude-opus-5-5", label: "Claude Opus 5.5", description: "강함·비쌈" },
  { provider: "openai", id: "gpt-5.4-mini", label: "GPT-5.4 mini", description: "빠름·저렴" },
  { provider: "openai", id: "gpt-5.5", label: "GPT-5.5", description: "균형" },
  { provider: "google", id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", description: "빠름·저렴" },
  { provider: "google", id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", description: "균형" },
];

/** 프로필에 저장되는 `"<provider>:<model>"` 값. */
export function modelValue(choice: Pick<ModelChoice, "provider" | "id">): string {
  return `${choice.provider}:${choice.id}`;
}

/** 저장된 모델 값이 정해진 목록 안에 있는가. */
export function isAllowedModel(modelId: string): boolean {
  return MODEL_CHOICES.some((c) => modelValue(c) === modelId);
}

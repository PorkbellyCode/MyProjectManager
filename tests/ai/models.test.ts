import { describe, expect, test } from "vitest";
import { MODEL_CHOICES, MODEL_DEFAULTS, defaultModelFor, isAllowedModel, modelValue } from "@/lib/ai/models";
import type { AgentRole } from "@/lib/agents/profiles";

const ROLES: AgentRole[] = ["resolver", "lead", "recommender", "summarizer", "repo"];

describe("모델 목록", () => {
  test("정해진 7개이고 값은 '제공자:모델 ID'", () => {
    expect(MODEL_CHOICES.map(modelValue)).toEqual([
      "anthropic:claude-haiku-5-5",
      "anthropic:claude-sonnet-5-5",
      "anthropic:claude-opus-5-5",
      "openai:gpt-5.4-mini",
      "openai:gpt-5.5",
      "google:gemini-3.5-flash-lite",
      "google:gemini-3.5-flash",
    ]);
    for (const c of MODEL_CHOICES) expect(c.label && c.description).toBeTruthy();
  });

  test("isAllowedModel: 목록 안은 true, 밖은 false", () => {
    expect(isAllowedModel("anthropic:claude-opus-5-5")).toBe(true);
    expect(isAllowedModel("openai:gpt-5.5")).toBe(true);
    expect(isAllowedModel("anthropic:custom")).toBe(false);
    expect(isAllowedModel("claude-opus-5-5")).toBe(false);
    expect(isAllowedModel("openai:claude-opus-5-5")).toBe(false);
    expect(isAllowedModel("")).toBe(false);
  });

  test("모든 제공자·역할의 기본 모델은 목록 안에 있다", () => {
    for (const provider of Object.keys(MODEL_DEFAULTS) as (keyof typeof MODEL_DEFAULTS)[]) {
      for (const role of ROLES) expect(isAllowedModel(defaultModelFor(provider, role))).toBe(true);
    }
  });
});

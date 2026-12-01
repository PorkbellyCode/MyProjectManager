import { describe, expect, test } from "vitest";
import { APICallError } from "ai";
import { classifyAiError } from "@/lib/ai/errors";
import { MissingAiKeyError } from "@/lib/ai/registry";
import { AgentTimeoutError } from "@/lib/ai/run-agent";

const api = (statusCode: number) =>
  new APICallError({ message: "bad key sk-proj-****…Ab1c", url: "https://x", requestBodyValues: {}, statusCode });

describe("classifyAiError", () => {
  test("분류별 고정 문구", () => {
    expect(classifyAiError(new MissingAiKeyError("openai"))).toEqual({ code: "missing_key", message: "AI API 키가 없어 진행하지 못했어요." });
    expect(classifyAiError(new AgentTimeoutError(1000)).code).toBe("timeout");
    expect(classifyAiError(api(401)).code).toBe("rejected");
    expect(classifyAiError(api(403)).code).toBe("rejected");
    expect(classifyAiError(api(500)).code).toBe("unknown");
    expect(classifyAiError("anything").code).toBe("unknown");
  });
  test("제공자 메시지는 결과에 들어가지 않는다", () => {
    for (const e of [api(401), api(500), new Error("sk-ant-secretsecret")]) {
      expect(classifyAiError(e).message).not.toMatch(/Ab1c|sk-|secret/);
    }
  });
});

describe("describeAiError", () => {
  test("상태 코드와 원인 종류만 남기고 메시지는 남기지 않는다", async () => {
    const { describeAiError } = await import("@/lib/ai/errors");
    const err = Object.assign(new Error("invalid x-api-key sk-ant-SECRET"), {
      statusCode: 529,
      cause: Object.assign(new Error("boom"), { code: "ECONNRESET" }),
    });
    const out = describeAiError(err);
    expect(out).toMatchObject({ name: "Error", statusCode: 529, cause: "Error", causeCode: "ECONNRESET" });
    expect(JSON.stringify(out)).not.toContain("SECRET");
  });
});

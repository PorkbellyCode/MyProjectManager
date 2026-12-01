import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  env: { APP_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=", MPM_FAKE_AI: undefined as string | undefined },
}));
vi.mock("@/lib/env", () => mockEnv);

import { createTestDb } from "../helpers/db";
import { enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { getActiveProfile } from "@/lib/agents/profiles";
import { AgentProfileRuleError, updateAgentProfile } from "@/lib/agents/update-profile";
import { getAiReadiness } from "@/lib/ai/readiness";
import { insertAiKeyUnchecked } from "@/lib/ai/keys";

let db: Db;
let close: () => Promise<void>;
let auth: ReturnType<typeof createAuth>;
let userId: string;
let n = 0;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  auth = createAuth(db);
  userId = (await signUp(auth, "lead@example.com", "리드")).id;
});
afterAll(async () => {
  await close();
});

async function project(providers: ("anthropic" | "openai" | "google")[] = ["anthropic"]) {
  const id = (await makeProject(db, auth, `um-${n++}`, userId, { defaultProvider: "anthropic" })).project.id;
  await enableAi(db, id, userId, providers);
  return id;
}

describe("updateAgentProfile", () => {
  test("모델만 바꿔도 새 버전 1개, 지시사항·도구·단계는 유지", async () => {
    const id = await project();
    const before = await getActiveProfile(db, id, "resolver");
    const r = await updateAgentProfile(db, { projectId: id, role: "resolver", instructions: before.instructions, modelId: "anthropic:claude-sonnet-5-5", editorId: userId });
    expect(r.changed).toBe(true);
    const after = await getActiveProfile(db, id, "resolver");
    expect(after).toMatchObject({ version: 2, modelId: "anthropic:claude-sonnet-5-5", instructions: before.instructions, toolNames: before.toolNames, maxSteps: before.maxSteps });
  });

  test("지시사항만 바꾸면 모델 유지, 둘 다 바꿔도 버전은 1개만 오른다", async () => {
    const id = await project();
    const before = await getActiveProfile(db, id, "lead");
    await updateAgentProfile(db, { projectId: id, role: "lead", instructions: "새 지시", editorId: userId });
    expect(await getActiveProfile(db, id, "lead")).toMatchObject({ version: 2, instructions: "새 지시", modelId: before.modelId });
    await updateAgentProfile(db, { projectId: id, role: "lead", instructions: "또 새 지시", modelId: "anthropic:claude-opus-5-5", editorId: userId });
    expect(await getActiveProfile(db, id, "lead")).toMatchObject({ version: 3, instructions: "또 새 지시", modelId: "anthropic:claude-opus-5-5" });
  });

  test("바뀐 게 없으면 새 버전을 만들지 않는다", async () => {
    const id = await project();
    const cur = await getActiveProfile(db, id, "resolver");
    const r = await updateAgentProfile(db, { projectId: id, role: "resolver", instructions: `  ${cur.instructions}  `, modelId: cur.modelId, editorId: userId });
    expect(r.changed).toBe(false);
    expect((await getActiveProfile(db, id, "resolver")).version).toBe(1);
    await updateAgentProfile(db, { projectId: id, role: "resolver", instructions: cur.instructions, editorId: userId });
    expect((await getActiveProfile(db, id, "resolver")).version).toBe(1);
  });

  test("목록 밖 모델은 거부한다", async () => {
    const id = await project();
    await expect(
      updateAgentProfile(db, { projectId: id, role: "resolver", instructions: "x", modelId: "anthropic:custom", editorId: userId }),
    ).rejects.toThrow("고를 수 없는 모델이에요.");
    expect((await getActiveProfile(db, id, "resolver")).version).toBe(1);
  });

  test("키가 없는 제공자의 모델은 거부한다", async () => {
    const id = await project(["anthropic"]);
    const err = await updateAgentProfile(db, { projectId: id, role: "resolver", instructions: "x", modelId: "openai:gpt-5.5", editorId: userId }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentProfileRuleError);
    expect(err.message).toBe("ChatGPT API 키를 먼저 등록해 주세요.");
    expect((await getActiveProfile(db, id, "resolver")).version).toBe(1);
  });

  test("목록 밖(옛 값) 모델을 쓰는 프로필도 목록 값으로 바꿀 수 있고, 모델을 안 건드리면 옛 값이 유지된다", async () => {
    const id = await project();
    await updateAgentProfile(db, { projectId: id, role: "repo", instructions: "a", editorId: userId }); // v2
    const { saveProfileVersion } = await import("@/lib/agents/profiles");
    const cur = await getActiveProfile(db, id, "repo");
    await saveProfileVersion(db, { projectId: id, role: "repo", instructions: cur.instructions, toolNames: cur.toolNames, modelId: "anthropic:legacy", maxSteps: cur.maxSteps, editorId: userId });
    await updateAgentProfile(db, { projectId: id, role: "repo", instructions: "b", editorId: userId });
    expect((await getActiveProfile(db, id, "repo")).modelId).toBe("anthropic:legacy");
    await updateAgentProfile(db, { projectId: id, role: "repo", instructions: "b", modelId: "anthropic:claude-haiku-5-5", editorId: userId });
    expect((await getActiveProfile(db, id, "repo")).modelId).toBe("anthropic:claude-haiku-5-5");
  });

  test("바꾼 뒤 getAiReadiness는 새 모델의 제공자 기준", async () => {
    const id = await project(["anthropic"]);
    await insertAiKeyUnchecked(db, { projectId: id, provider: "openai", key: "sk-x-0000", actorId: userId });
    expect((await getAiReadiness(db, id)).repoAnalysis).toEqual({ ok: true, missing: [] });
    await updateAgentProfile(db, { projectId: id, role: "repo", instructions: (await getActiveProfile(db, id, "repo")).instructions, modelId: "openai:gpt-5.5", editorId: userId });
    expect((await getAiReadiness(db, id)).repoAnalysis).toEqual({ ok: true, missing: [] });
    // 키를 지우면 새 제공자(openai)가 없다고 나온다.
    const { deleteAiKey } = await import("@/lib/ai/keys");
    await deleteAiKey(db, id, "openai");
    expect((await getAiReadiness(db, id)).repoAnalysis).toEqual({ ok: false, missing: ["openai"] });
    expect((await getAiReadiness(db, id)).ticketReview.ok).toBe(true);
  });
});

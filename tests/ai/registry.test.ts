import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  env: {
    APP_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
    MPM_FAKE_AI: undefined as string | undefined,
  },
}));
vi.mock("@/lib/env", () => mockEnv);

import { createTestDb } from "../helpers/db";
import { makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { insertAiKeyUnchecked } from "@/lib/ai/keys";
import { getModel, MissingAiKeyError } from "@/lib/ai/registry";

let db: Db;
let close: () => Promise<void>;
let userId: string;
let A: string;
let B: string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  userId = (await signUp(auth, "lead@example.com", "리드")).id;
  A = (await makeProject(db, auth, "proj-a", userId)).project.id;
  B = (await makeProject(db, auth, "proj-b", userId)).project.id;
  await insertAiKeyUnchecked(db, { projectId: A, provider: "anthropic", key: "sk-ant-test-a-1234", actorId: userId });
});
afterAll(async () => {
  await close();
});

describe("getModel", () => {
  test("프로젝트 키로 모델을 만든다", async () => {
    const m = await getModel(db, A, "anthropic:claude-sonnet-5-5");
    expect(typeof m === "object" && "provider" in m && String(m.provider)).toContain("anthropic");
  });

  test("키 없는 제공자는 MissingAiKeyError", async () => {
    const err = await getModel(db, A, "openai:gpt-5.5").catch((e) => e);
    expect(err).toBeInstanceOf(MissingAiKeyError);
    expect(err.provider).toBe("openai");
    expect(err.message).toBe("AI API 키가 없어 진행하지 못했어요.");
  });

  test("다른 프로젝트 키를 쓰지 않는다", async () => {
    await expect(getModel(db, B, "anthropic:claude-sonnet-5-5")).rejects.toBeInstanceOf(MissingAiKeyError);
  });

  test("모르는 제공자는 한국어 오류", async () => {
    await expect(getModel(db, A, "foo:bar")).rejects.toThrow("알 수 없는");
  });
});

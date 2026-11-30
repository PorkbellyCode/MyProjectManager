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
import { ensureDefaultProfiles, saveProfileVersion } from "@/lib/agents/profiles";
import { insertAiKeyUnchecked } from "@/lib/ai/keys";
import { MissingAiKeyError } from "@/lib/ai/registry";
import { getAiReadiness, requireAiReady } from "@/lib/ai/readiness";

let db: Db;
let close: () => Promise<void>;
let userId: string;
let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  auth = createAuth(db);
  userId = (await signUp(auth, "lead@example.com", "리드")).id;
});
afterAll(async () => {
  await close();
});

async function freshProject(slug: string) {
  const id = (await makeProject(db, auth, slug, userId, { defaultProvider: "anthropic" })).project.id;
  await ensureDefaultProfiles(db, id, userId);
  return id;
}

describe("getAiReadiness", () => {
  test("키가 없으면 둘 다 준비 안 됨", async () => {
    const p = await freshProject("r-none");
    expect(await getAiReadiness(db, p)).toEqual({
      ticketReview: { ok: false, missing: ["anthropic"] },
      repoAnalysis: { ok: false, missing: ["anthropic"] },
    });
    await expect(requireAiReady(db, p, "ticketReview")).rejects.toBeInstanceOf(MissingAiKeyError);
  });

  test("anthropic 키가 있으면 둘 다 준비됨", async () => {
    const p = await freshProject("r-ok");
    await insertAiKeyUnchecked(db, { projectId: p, provider: "anthropic", key: "sk-ant-0000", actorId: userId });
    const r = await getAiReadiness(db, p);
    expect(r.ticketReview).toEqual({ ok: true, missing: [] });
    expect(r.repoAnalysis).toEqual({ ok: true, missing: [] });
    await expect(requireAiReady(db, p, "repoAnalysis")).resolves.toBeUndefined();
  });

  test("repo 프로필만 openai면 repoAnalysis만 openai 키를 요구한다", async () => {
    const p = await freshProject("r-mixed");
    await insertAiKeyUnchecked(db, { projectId: p, provider: "anthropic", key: "sk-ant-0000", actorId: userId });
    await saveProfileVersion(db, {
      projectId: p, role: "repo", instructions: "x", toolNames: [], modelId: "openai:gpt-5.5", maxSteps: 3, editorId: userId,
    });
    const r = await getAiReadiness(db, p);
    expect(r.repoAnalysis).toEqual({ ok: false, missing: ["openai"] });
    expect(r.ticketReview.ok).toBe(true);
    await expect(requireAiReady(db, p, "repoAnalysis")).rejects.toMatchObject({ provider: "openai" });
  });

  test("프로필이 없으면 준비 안 됨, 예외 없음", async () => {
    const id = (await makeProject(db, auth, "r-noprofile", userId, { defaultProvider: "anthropic" })).project.id;
    const r = await getAiReadiness(db, id);
    expect(r.ticketReview.ok).toBe(false);
    expect(r.repoAnalysis.ok).toBe(false);
    expect(r.ticketReview.missing).toEqual([]);
    await expect(requireAiReady(db, id, "ticketReview")).rejects.toThrow();
  });

  test("프로필 없음이 아닌 오류는 그대로 올라온다", async () => {
    const p = await freshProject("r-error");
    const spy = vi.spyOn(await import("@/lib/agents/profiles"), "getActiveProfile").mockRejectedValueOnce(new Error("db down"));
    await expect(getAiReadiness(db, p)).rejects.toThrow("db down");
    spy.mockRestore();
  });
});

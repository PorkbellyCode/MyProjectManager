import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";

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
import { projectAiKeys } from "@/lib/db/schema";
import {
  AiKeyRuleError,
  deleteAiKey,
  getDecryptedAiKey,
  listAiKeys,
  saveAiKey,
  verifyProviderKey,
} from "@/lib/ai/keys";

let db: Db;
let close: () => Promise<void>;
let userId: string;
let A: string;
let B: string;

const ok = async () => "ok" as const;
const rows = (projectId: string) => db.select().from(projectAiKeys).where(eq(projectAiKeys.projectId, projectId));

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  userId = (await signUp(auth, "lead@example.com", "리드")).id;
  A = (await makeProject(db, auth, "proj-a", userId)).project.id;
  B = (await makeProject(db, auth, "proj-b", userId)).project.id;
});
afterAll(async () => {
  await close();
});

describe("프로젝트 AI 키", () => {
  test("저장하면 암호문만 남고 last4가 맞다", async () => {
    const s = await saveAiKey(db, { projectId: A, provider: "openai", key: "  sk-test-1234abcd \n", actorId: userId }, ok);
    expect(s.last4).toBe("abcd");
    const [row] = await rows(A);
    expect(row.keyEnc).not.toContain("sk-test");
    expect(row.keyLast4).toBe("abcd");
    expect(await getDecryptedAiKey(db, A, "openai")).toBe("sk-test-1234abcd");
  });

  test("검증 거절이면 저장하지 않는다", async () => {
    await expect(
      saveAiKey(db, { projectId: B, provider: "anthropic", key: "sk-ant-bad-0000", actorId: userId }, async () => "rejected"),
    ).rejects.toThrow("키가 올바르지 않거나 권한이 없어요.");
    expect(await rows(B)).toHaveLength(0);
    const err = await saveAiKey(db, { projectId: B, provider: "anthropic", key: "sk-ant-bad-0000", actorId: userId }, async () => "unavailable").catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AiKeyRuleError);
    expect(err.message).toBe("지금은 확인할 수 없어요. 잠시 뒤 다시 시도해 주세요.");
    expect(err.message).not.toContain("sk-ant");
    expect(await rows(B)).toHaveLength(0);
  });

  test("빈 값이면 AiKeyRuleError", async () => {
    await expect(saveAiKey(db, { projectId: B, provider: "google", key: "   ", actorId: userId }, ok)).rejects.toBeInstanceOf(AiKeyRuleError);
  });

  test("같은 제공자 재저장은 교체", async () => {
    await saveAiKey(db, { projectId: B, provider: "google", key: "AIza-first-1111", actorId: userId }, ok);
    await saveAiKey(db, { projectId: B, provider: "google", key: "AIza-second-2222", actorId: userId }, ok);
    const r = await rows(B);
    expect(r).toHaveLength(1);
    expect(r[0].keyLast4).toBe("2222");
    expect(await getDecryptedAiKey(db, B, "google")).toBe("AIza-second-2222");
  });

  test("다른 프로젝트 행으로 암호문을 옮기면 복호화 실패", async () => {
    const [a] = await rows(A);
    await saveAiKey(db, { projectId: B, provider: "openai", key: "sk-other-9999", actorId: userId }, ok);
    await db.update(projectAiKeys).set({ keyEnc: a.keyEnc }).where(eq(projectAiKeys.projectId, B));
    await expect(getDecryptedAiKey(db, B, "openai")).rejects.toThrow();
  });

  test("키가 없으면 null", async () => {
    expect(await getDecryptedAiKey(db, A, "anthropic")).toBeNull();
  });

  test("listAiKeys는 평문 필드가 없다", async () => {
    const list = await listAiKeys(db, A);
    expect(list.length).toBeGreaterThan(0);
    for (const k of list) {
      expect(Object.keys(k).sort()).toEqual(["last4", "provider", "verifiedAt"]);
    }
    expect(JSON.stringify(list)).not.toContain("sk-test");
  });

  test("삭제", async () => {
    await deleteAiKey(db, A, "openai");
    expect(await rows(A)).toHaveLength(0);
    expect(await getDecryptedAiKey(db, A, "openai")).toBeNull();
  });

  test("가짜 모드 검증", async () => {
    mockEnv.env.MPM_FAKE_AI = "1";
    try {
      expect(await verifyProviderKey("openai", "fake-x")).toBe("ok");
      expect(await verifyProviderKey("openai", "sk-x")).toBe("rejected");
    } finally {
      mockEnv.env.MPM_FAKE_AI = undefined;
    }
  });

  test("실제 검증은 상태 코드로 분류한다", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const respond = (status: number | "throw") =>
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
        if (status === "throw") throw new Error("boom sk-leak-12345678");
        return new Response("{}", { status });
      });
    try {
      respond(200);
      expect(await verifyProviderKey("anthropic", "k")).toBe("ok");
      expect(calls[0].url).toContain("api.anthropic.com/v1/models");
      respond(401);
      expect(await verifyProviderKey("openai", "k")).toBe("rejected");
      respond(403);
      expect(await verifyProviderKey("google", "k")).toBe("rejected");
      respond(500);
      expect(await verifyProviderKey("openai", "k")).toBe("unavailable");
      respond("throw");
      expect(await verifyProviderKey("openai", "k")).toBe("unavailable");
    } finally {
      vi.restoreAllMocks();
    }
  });
});

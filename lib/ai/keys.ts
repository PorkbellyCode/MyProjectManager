// 서버 전용 모듈이다(node:crypto와 DB를 import한다). 클라이언트 번들에서 import하지 않는다.
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { projectAiKeys, type AiProvider } from "@/lib/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";

export type AiKeySummary = { provider: AiProvider; last4: string; verifiedAt: Date };
export type VerifyResult = "ok" | "rejected" | "unavailable";
export type KeyVerifier = (provider: AiProvider, key: string) => Promise<VerifyResult>;

/** 화면에 그대로 보이는 고정 문구만 담는다. 제공자 에러나 키는 절대 넣지 않는다. */
export class AiKeyRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiKeyRuleError";
  }
}

const MSG_EMPTY = "키를 입력해 주세요.";
const MSG_REJECTED = "키가 올바르지 않거나 권한이 없어요.";
const MSG_UNAVAILABLE = "지금은 확인할 수 없어요. 잠시 뒤 다시 시도해 주세요.";

const aadFor = (projectId: string, provider: AiProvider) => `ai-key:${projectId}:${provider}`;

function verifyRequest(provider: AiProvider, key: string): { url: string; headers: Record<string, string> } {
  switch (provider) {
    case "anthropic":
      return { url: "https://api.anthropic.com/v1/models", headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } };
    case "openai":
      return { url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${key}` } };
    case "google":
      return { url: "https://generativelanguage.googleapis.com/v1beta/models", headers: { "x-goog-api-key": key } };
  }
}

/** 제공자별 무료 조회 호출로 키를 확인한다. 상태 코드만 보고 분류하며 응답 본문은 읽지 않는다. */
export const verifyProviderKey: KeyVerifier = async (provider, key) => {
  if (env.MPM_FAKE_AI === "1") return key.startsWith("fake-") ? "ok" : "rejected";
  const { url, headers } = verifyRequest(provider, key);
  try {
    const res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 401 || res.status === 403) return "rejected";
    if (res.status >= 200 && res.status < 300) return "ok";
    return "unavailable";
  } catch {
    return "unavailable";
  }
};

async function upsertEncrypted(db: Db, input: { projectId: string; provider: AiProvider; key: string; actorId: string }): Promise<AiKeySummary> {
  const now = new Date();
  const values = {
    keyEnc: encrypt(input.key, { aad: aadFor(input.projectId, input.provider) }),
    keyLast4: input.key.slice(-4),
    verifiedAt: now,
    createdBy: input.actorId,
    updatedAt: now,
  };
  await db
    .insert(projectAiKeys)
    .values({ projectId: input.projectId, provider: input.provider, ...values })
    .onConflictDoUpdate({ target: [projectAiKeys.projectId, projectAiKeys.provider], set: values });
  return { provider: input.provider, last4: values.keyLast4, verifiedAt: now };
}

/** 테스트·시드 전용: 제공자 검증 없이 암호화해 저장한다. 화면 경로에서는 쓰지 않는다. */
export async function insertAiKeyUnchecked(
  db: Db,
  input: { projectId: string; provider: AiProvider; key: string; actorId: string },
): Promise<AiKeySummary> {
  return upsertEncrypted(db, input);
}

/** 키를 검증한 뒤 암호화해 저장(같은 제공자면 교체)한다. 검증 실패한 키는 저장하지 않는다. */
export async function saveAiKey(
  db: Db,
  input: { projectId: string; provider: AiProvider; key: string; actorId: string },
  verify: KeyVerifier = verifyProviderKey,
): Promise<AiKeySummary> {
  const key = input.key.trim();
  if (!key) throw new AiKeyRuleError(MSG_EMPTY);
  const result = await verify(input.provider, key);
  if (result === "rejected") throw new AiKeyRuleError(MSG_REJECTED);
  if (result !== "ok") throw new AiKeyRuleError(MSG_UNAVAILABLE);

  return upsertEncrypted(db, { ...input, key });
}

export async function deleteAiKey(db: Db, projectId: string, provider: AiProvider): Promise<void> {
  await db.delete(projectAiKeys).where(and(eq(projectAiKeys.projectId, projectId), eq(projectAiKeys.provider, provider)));
}

export async function listAiKeys(db: Db, projectId: string): Promise<AiKeySummary[]> {
  const rows = await db
    .select({ provider: projectAiKeys.provider, last4: projectAiKeys.keyLast4, verifiedAt: projectAiKeys.verifiedAt })
    .from(projectAiKeys)
    .where(eq(projectAiKeys.projectId, projectId))
    .orderBy(projectAiKeys.provider);
  return rows;
}

/** 복호화는 이 함수 한 곳에서만. 반환된 평문은 SDK 생성자에 바로 넘기고 오래 들고 있지 않는다. */
export async function getDecryptedAiKey(db: Db, projectId: string, provider: AiProvider): Promise<string | null> {
  const [row] = await db
    .select({ keyEnc: projectAiKeys.keyEnc })
    .from(projectAiKeys)
    .where(and(eq(projectAiKeys.projectId, projectId), eq(projectAiKeys.provider, provider)))
    .limit(1);
  return row ? decrypt(row.keyEnc, { aad: aadFor(projectId, provider) }) : null;
}

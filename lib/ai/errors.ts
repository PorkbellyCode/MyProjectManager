import { APICallError } from "ai";
import { AgentTimeoutError } from "./run-agent";
import { MissingAiKeyError } from "./registry";
import { redactSecrets } from "./redact";

export type AiErrorCode = "missing_key" | "rejected" | "billing" | "rate_limited" | "overloaded" | "timeout" | "unknown";

const COPY: Record<AiErrorCode, string> = {
  missing_key: "AI API 키가 없어 진행하지 못했어요.",
  rejected: "AI 제공자가 키를 거절했어요. 키를 확인해 주세요.",
  billing: "AI 제공자 계정의 크레딧이 부족하거나 결제에 문제가 있어요. 제공자 콘솔에서 결제·한도를 확인해 주세요.",
  rate_limited: "AI 제공자의 요청 한도를 넘었어요. 잠시 뒤에 다시 시도해 주세요.",
  overloaded: "AI 제공자가 지금 혼잡해요. 잠시 뒤에 다시 시도해 주세요.",
  timeout: "AI 응답 시간이 초과됐어요.",
  unknown: "AI 처리 중 문제가 생겼어요.",
};

/**
 * AI 호출 오류를 고정 문구로 분류한다. 제공자가 준 메시지는 키 조각이 들어 있을 수 있어 저장·표시하지 않는다.
 * 저장·표시하는 곳은 모두 이 함수를 거친다.
 */
export function classifyAiError(err: unknown): { code: AiErrorCode; message: string } {
  let code: AiErrorCode = "unknown";
  if (err instanceof MissingAiKeyError) code = "missing_key";
  else if (err instanceof AgentTimeoutError) code = "timeout";
  else if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    const { type, message } = providerError(err);
    const text = `${type ?? ""} ${message ?? ""}`;
    // 크레딧·결제 문제는 제공자마다 상태 코드가 달라서(Anthropic 400, OpenAI 429 insufficient_quota) 문구로 먼저 가린다.
    if (/credit balance|billing|insufficient_quota|quota exceeded|payment/i.test(text)) code = "billing";
    else if (status === 401 || status === 403) code = "rejected";
    else if (status === 429) code = "rate_limited";
    else if (status === 529 || status === 503 || /overloaded/i.test(text)) code = "overloaded";
  }
  return { code, message: COPY[code] };
}

/** 제공자 오류 응답 본문(JSON)에서 오류 종류와 메시지를 꺼낸다. Anthropic·OpenAI·Google 형식을 모두 본다. */
function providerError(err: APICallError): { type?: string; message?: string } {
  const data = (err.data ?? safeJson(err.responseBody)) as
    | { error?: { type?: unknown; code?: unknown; status?: unknown; message?: unknown } | string; type?: unknown; message?: unknown }
    | undefined;
  const inner = typeof data?.error === "object" && data.error ? data.error : undefined;
  const pick = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    type: pick(inner?.type) ?? pick(inner?.code) ?? pick(inner?.status) ?? pick(data?.type),
    message: pick(inner?.message) ?? pick(typeof data?.error === "string" ? data.error : undefined) ?? pick(data?.message),
  };
}

function safeJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * 서버 로그용 오류 요약. 오류 원문(Error.message)은 빼고, 제공자 응답의 오류 종류·메시지는 키 모양을 가리고 300자로 잘라 남긴다.
 */
export function describeAiError(err: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = { name: err instanceof Error ? err.name : typeof err };
  const e = err as { statusCode?: unknown; code?: unknown; finishReason?: unknown; cause?: unknown };
  if (typeof e?.statusCode === "number") out.statusCode = e.statusCode;
  if (typeof e?.code === "string") out.code = e.code;
  if (typeof e?.finishReason === "string") out.finishReason = e.finishReason;
  if (APICallError.isInstance(err)) {
    // 원인을 가릴 수 있게 제공자 오류 종류·메시지를 남기되, 키 모양은 가리고 길이를 자른다.
    const p = providerError(err);
    if (p.type) out.providerType = p.type;
    if (p.message) out.providerMessage = redactSecrets(p.message).slice(0, 300);
  }
  const cause = e?.cause as { name?: unknown; code?: unknown } | undefined;
  if (typeof cause?.name === "string") out.cause = cause.name;
  if (typeof cause?.code === "string") out.causeCode = cause.code;
  return out;
}

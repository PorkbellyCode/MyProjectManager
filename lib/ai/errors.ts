import { APICallError } from "ai";
import { AgentTimeoutError } from "./run-agent";
import { MissingAiKeyError } from "./registry";

export type AiErrorCode = "missing_key" | "rejected" | "timeout" | "unknown";

const COPY: Record<AiErrorCode, string> = {
  missing_key: "AI API 키가 없어 진행하지 못했어요.",
  rejected: "AI 제공자가 키를 거절했어요. 키를 확인해 주세요.",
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
  else if (APICallError.isInstance(err) && (err.statusCode === 401 || err.statusCode === 403)) code = "rejected";
  return { code, message: COPY[code] };
}

/**
 * 서버 로그용 오류 요약. 제공자 메시지는 키 조각이 섞일 수 있어 빼고, 원인을 가릴 수 있는 값만 남긴다.
 */
export function describeAiError(err: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = { name: err instanceof Error ? err.name : typeof err };
  const e = err as { statusCode?: unknown; code?: unknown; finishReason?: unknown; cause?: unknown };
  if (typeof e?.statusCode === "number") out.statusCode = e.statusCode;
  if (typeof e?.code === "string") out.code = e.code;
  if (typeof e?.finishReason === "string") out.finishReason = e.finishReason;
  const cause = e?.cause as { name?: unknown; code?: unknown } | undefined;
  if (typeof cause?.name === "string") out.cause = cause.name;
  if (typeof cause?.code === "string") out.causeCode = cause.code;
  return out;
}

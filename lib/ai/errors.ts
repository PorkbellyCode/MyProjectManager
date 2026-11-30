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

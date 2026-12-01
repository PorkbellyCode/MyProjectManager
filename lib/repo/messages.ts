/**
 * 분석 실패 스냅샷의 error를 화면 문구로 바꾼다.
 * 형식: `source:<code>: <msg>`(레포 가져오기) / `ai:<code>: <msg>`(AI 분석). 접두 없는 옛 값("<code>: <msg>")은 출처 코드로 본다.
 */
const SOURCE_COPY: Record<string, string> = {
  not_found: "레포를 찾을 수 없어요",
  unauthorized: "토큰 권한을 확인해 주세요",
  rate_limited: "GitHub 요청 한도를 넘었어요. 잠시 뒤에 다시 분석해 주세요",
  unknown: "레포 정보를 가져오지 못했어요",
};

const AI_COPY: Record<string, string> = {
  missing_key: "AI API 키가 없어요",
  rejected: "AI 키가 거절됐어요",
  billing: "AI 제공자 계정의 크레딧이 부족하거나 결제에 문제가 있어요. 제공자 콘솔을 확인해 주세요",
  rate_limited: "AI 요청 한도를 넘었어요. 잠시 뒤에 다시 분석해 주세요",
  overloaded: "AI 제공자가 혼잡해요. 잠시 뒤에 다시 분석해 주세요",
  timeout: "AI 분석 시간이 초과됐어요",
  unknown: "AI 분석 중 문제가 생겼어요",
};

const FALLBACK = "분석 중 문제가 생겼어요. 잠시 뒤에 다시 분석해 주세요";

export function repoFailureText(error: string | null): string {
  const parts = (error ?? "").split(":");
  const head = parts[0]?.trim() ?? "";
  if (head === "ai") return AI_COPY[parts[1]?.trim() ?? ""] ?? AI_COPY.unknown;
  if (head === "source") return SOURCE_COPY[parts[1]?.trim() ?? ""] ?? SOURCE_COPY.unknown;
  // 접두 없는 옛 값: 기존 규칙(첫 토큰이 출처 코드). 옛 unknown은 기존 문구를 유지한다.
  return (head !== "unknown" ? SOURCE_COPY[head] : undefined) ?? FALLBACK;
}

export const TRUNCATED_NOTICE = "레포가 커서 일부만 분석했어요.";

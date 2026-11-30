import { z } from "zod";
import type { RequiredField } from "@/lib/agents/interview";
import type { SummaryOrigin } from "@/lib/db/schema/review";
import type { Urgency } from "@/lib/db/schema/tickets";
import { URGENCY_LABEL } from "@/lib/tickets/labels";

export const UNKNOWN_TEXT = "알 수 없음";

/** 모델 출력. 열린 키 객체는 strict 스키마에 못 쓰므로 항목은 {key, value} 배열로 받는다(R21). */
export const SummaryResult = z.object({
  summary: z.string().describe("무엇이 문제이고 무엇이 필요한지 짧은 마크다운"),
  fields: z
    .array(z.object({ key: z.string(), value: z.string().nullable() }))
    .describe("필요 정보 key별 값. 답을 못 받았으면 '알 수 없음', 해당 없으면 null"),
  fillRate: z.number().describe("채운 필수 항목 수 / 전체 필수 항목 수"),
  urgencyNote: z
    .string()
    .nullable()
    .describe("긴급도에 대한 추가 참고 맥락(한국어). 요청자가 정한 긴급도 값 자체는 코드가 표시하므로 반복하지 않는다. 덧붙일 맥락이 없으면 null"),
});
export type SummaryResult = z.infer<typeof SummaryResult>;

/** 코드가 정규화한 정리 결과(저장·마크다운용). fields는 key → 값 맵. */
export type SummaryData = {
  summary: string;
  fields: Record<string, string | null>;
  fillRate: number;
  urgencyNote: string | null;
};

export const summarizeSystem = (instructions: string, fields: RequiredField[]) =>
  `${instructions}

# 이번 작업: 정리본 만들기
요청자의 원문과 인터뷰 답변을 개발자가 읽기 좋게 정리합니다. 마크다운 전체가 아니라 아래 구조의 값만 답합니다(문서는 코드가 만듭니다).
- summary: 두세 문장 요약.
- fields: 아래 key마다 값 하나. 원문이나 답변에 없으면 null, 요청자가 "모르겠어요"로 답했으면 "${UNKNOWN_TEXT}". 없는 내용을 지어내지 않습니다.
- fillRate: 채운 필수 항목 수 / 전체 필수 항목 수 (참고용, 코드가 다시 계산합니다).
- urgencyNote: 요청자가 정한 긴급도는 코드가 따로 표시하니 반복하지 않습니다. 긴급도와 관련해 개발자가 참고할 맥락(예: 영향받는 사용자 범위)이 원문이나 답변에 있을 때만 한국어로 한 문장 적고, 없으면 null입니다. 긴급도를 판단하거나 바꾸라고 하지 않습니다.

## 필요 정보 key
${fields.map((x) => `- ${x.key}: ${x.label}${x.required ? " (필수)" : ""}`).join("\n")}`;

/** 필수 항목 중 실제 값이 있는 비율(알 수 없음·비어 있음 제외). 필수 항목이 없으면 1. */
export function computeFillRate(fields: RequiredField[], values: Record<string, string | null>): number {
  const required = fields.filter((x) => x.required);
  if (required.length === 0) return 1;
  const filled = required.filter((x) => {
    const v = values[x.key];
    return typeof v === "string" && v.trim() !== "" && v !== UNKNOWN_TEXT;
  }).length;
  return Math.round((filled / required.length) * 100) / 100;
}


/** 모델 문구에 섞인 영어 긴급도 값(low/normal/high/urgent)을 한국어 이름으로 바꾼다. */
function koreanUrgencyText(text: string): string {
  return text.replace(/\b(low|normal|high|urgent)\b/gi, (m) => URGENCY_LABEL[m.toLowerCase() as Urgency]);
}

/** 요청자가 정한 값을 되풀이한 문구인지(코드가 이미 표시하므로 버린다). */
const RESTATES_REQUESTER_URGENCY = /요청자가\s*(정한|표시한|고른)\s*긴급도/;

/** 정리본 마크다운. 모델이 아니라 코드가 같은 입력에 같은 결과를 만든다. */
export function renderSummaryMarkdown(input: {
  result: SummaryData;
  fields: RequiredField[];
  generatedFrom: SummaryOrigin;
  urgency: Urgency;
}): string {
  const { result, fields, generatedFrom, urgency } = input;
  const lines: string[] = ["## 요약", "", result.summary.trim(), "", "## 필요 정보", ""];
  for (const x of fields) {
    const v = result.fields[x.key];
    if (v === null || v === undefined) continue;
    lines.push(`- **${x.label}**: ${v}`);
  }
  const required = fields.filter((x) => x.required);
  const filled = required.filter((x) => {
    const v = result.fields[x.key];
    return typeof v === "string" && v.trim() !== "" && v !== UNKNOWN_TEXT;
  }).length;
  lines.push("", `채움률: ${Math.round(result.fillRate * 100)}% (필수 ${filled}/${required.length})`);
  if (generatedFrom === "original_only") lines.push("", "> 인터뷰 없이 제출됨");
  const note = result.urgencyNote?.trim() ? koreanUrgencyText(result.urgencyNote.trim()) : "";
  if (note && RESTATES_REQUESTER_URGENCY.test(note)) {
    lines.push("", `> 요청자가 정한 긴급도: ${URGENCY_LABEL[urgency]}`);
  } else if (note) {
    lines.push("", `> 긴급도 참고: ${note} (요청자가 정한 긴급도: ${URGENCY_LABEL[urgency]})`);
  }
  return lines.join("\n");
}

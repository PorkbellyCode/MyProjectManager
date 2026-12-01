/**
 * 사이트 전체 날짜 표기(형준 결정 2026-12-01: 표기 통일, 한글 병행 표기 안 씀).
 * 한국 시각, 숫자는 두 자리, 24시간.
 * - 목록·이력·알림처럼 촘촘한 곳: formatStamp "12/01 08:05"
 * - 생성일처럼 따로 보여주는 날짜: formatDateTime "2026/12/01 08:05"(연도 포함)
 */
const parts = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Seoul",
});

function p(d: Date) {
  const o = Object.fromEntries(parts.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: o.year, m: o.month, d: o.day, h: o.hour, min: o.minute };
}

/** "12/01 08:05" */
export function formatStamp(date: Date): string {
  const x = p(date);
  return `${x.m}/${x.d} ${x.h}:${x.min}`;
}

/** "2026/12/01 08:05" */
export function formatDateTime(date: Date): string {
  const x = p(date);
  return `${x.y}/${x.m}/${x.d} ${x.h}:${x.min}`;
}

/** "2026/12/01" */
export function formatDate(date: Date): string {
  const x = p(date);
  return `${x.y}/${x.m}/${x.d}`;
}

/** "08:05" */
export function formatTime(date: Date): string {
  const x = p(date);
  return `${x.h}:${x.min}`;
}

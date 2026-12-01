import { describe, expect, test } from "vitest";
import { formatDate, formatDateTime, formatStamp, formatTime } from "@/lib/datetime";

// 2026-12-01 08:05 KST = 2026-11-30T23:05Z
const d = new Date("2026-11-30T23:05:00Z");
const midnight = new Date("2026-11-30T15:00:00Z"); // 12/01 00:00 KST

describe("날짜 표기 통일(한국 시각, 숫자 두 자리, 24시간)", () => {
  test("목록용 짧은 시각: MM/DD HH:mm", () => {
    expect(formatStamp(d)).toBe("12/01 08:05");
    expect(formatStamp(midnight)).toBe("12/01 00:00");
  });
  test("상세용 날짜·시각: YYYY/MM/DD HH:mm", () => {
    expect(formatDateTime(d)).toBe("2026/12/01 08:05");
  });
  test("날짜만: YYYY/MM/DD", () => {
    expect(formatDate(d)).toBe("2026/12/01");
  });
  test("시각만: HH:mm", () => {
    expect(formatTime(midnight)).toBe("00:00");
  });
});

import { describe, expect, test } from "vitest";
import { MAX_COLUMN_WIDTH, parseColumnWidths, RESIZABLE_COLUMNS } from "@/lib/tickets/column-widths";

describe("티켓 목록 열 너비 저장값 해석", () => {
  test("없거나 깨졌거나 객체가 아니면 빈 값(기본 폭)", () => {
    expect(parseColumnWidths(null)).toEqual({});
    expect(parseColumnWidths("not json")).toEqual({});
    expect(parseColumnWidths("[1,2]")).toEqual({});
    expect(parseColumnWidths("null")).toEqual({});
  });

  test("범위 밖은 보정하고, 모르는 열·제목·숫자 아닌 값은 버린다", () => {
    expect(parseColumnWidths('{"author":40,"status":999,"created":130,"title":500,"x":100,"urgency":"wide"}')).toEqual({
      author: RESIZABLE_COLUMNS.author.min,
      status: MAX_COLUMN_WIDTH,
      created: 130,
    });
  });

  test("기본 폭(스펙 값)", () => {
    expect(Object.fromEntries(Object.entries(RESIZABLE_COLUMNS).map(([k, v]) => [k, v.size]))).toEqual({
      number: 72,
      author: 100,
      created: 120,
      category: 96,
      urgency: 96,
      status: 120,
      group: 120,
      assignee: 110,
    });
    expect(MAX_COLUMN_WIDTH).toBe(480);
  });
});

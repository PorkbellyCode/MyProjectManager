import { describe, expect, test } from "vitest";
import type { Db } from "@/lib/db";
import { buildTools } from "@/lib/agents/tools";
import { DEFAULT_TOOL_NAMES } from "@/lib/agents/defaults";
import { TOOL_LABELS, toolLabel } from "@/lib/agents/tool-labels";

describe("도구 표시 이름", () => {
  test("lib/agents/tools.ts에 등록된 모든 도구에 이름·설명이 있다", () => {
    const names = Object.keys(buildTools({ db: {} as Db, projectId: "p", ticketId: null }));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(TOOL_LABELS[n], `${n} 라벨 없음`).toBeDefined();
      expect(TOOL_LABELS[n].name.trim()).not.toBe("");
      expect(TOOL_LABELS[n].description.trim()).not.toBe("");
    }
  });

  test("기본 프로필이 쓰는 도구도 모두 라벨이 있다", () => {
    for (const names of Object.values(DEFAULT_TOOL_NAMES)) for (const n of names) expect(TOOL_LABELS[n]).toBeDefined();
  });

  test("모르는 도구 이름은 원래 이름으로 보인다", () => {
    expect(toolLabel("searchTickets").name).toBe("비슷한 티켓 찾기");
    expect(toolLabel("mystery")).toEqual({ name: "mystery", description: "" });
  });
});

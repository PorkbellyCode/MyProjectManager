import { describe, expect, test } from "vitest";
import type { TargetOptions } from "@/lib/tickets/detail";
import { describeTarget, groupsOfUser, peopleInGroup, pickGroup, pickUser } from "@/lib/tickets/target-label";
import { NO_TARGET } from "@/lib/tickets/targets";

const opts: TargetOptions = {
  people: [
    { id: "lead", name: "리드", role: "lead" },
    { id: "multi", name: "둘다", role: "developer" },
    { id: "solo", name: "혼자", role: "developer" },
  ],
  groups: [
    { id: "g1", name: "백엔드", scope: "", memberIds: ["solo", "multi"] },
    { id: "g2", name: "프론트", scope: "", memberIds: ["multi"] },
  ],
};

describe("담당 그룹 · 담당자 고르기", () => {
  test("소속 그룹 1개인 사람을 고르면 그룹 자동 선택", () => expect(pickUser(opts, NO_TARGET, "solo")).toEqual({ groupId: "g1", userId: "solo" }));
  test("소속 그룹 여러 개면 그룹 빈 값", () => expect(pickUser(opts, NO_TARGET, "multi")).toEqual({ groupId: null, userId: "multi" }));
  test("그룹 없는 사람(리드)이면 그룹 빈 값", () => expect(pickUser(opts, NO_TARGET, "lead")).toEqual({ groupId: null, userId: "lead" }));
  test("이미 고른 그룹 안의 사람이면 그룹 유지", () => expect(pickUser(opts, { groupId: "g2", userId: null }, "multi")).toEqual({ groupId: "g2", userId: "multi" }));
  test("담당자를 비우면 그룹은 유지", () => expect(pickUser(opts, { groupId: "g1", userId: "solo" }, null)).toEqual({ groupId: "g1", userId: null }));
  test("그룹을 고르면 그 그룹원이 아닌 담당자는 비운다", () => expect(pickGroup(opts, { groupId: null, userId: "solo" }, "g2")).toEqual({ groupId: "g2", userId: null }));
  test("그룹을 고를 때 담당자가 그 그룹원이면 유지", () => expect(pickGroup(opts, { groupId: null, userId: "multi" }, "g2")).toEqual({ groupId: "g2", userId: "multi" }));
  test("그룹을 지우면 담당자는 유지", () => expect(pickGroup(opts, { groupId: "g1", userId: "solo" }, null)).toEqual({ groupId: null, userId: "solo" }));
  test("peopleInGroup(null)은 전체, 그룹이면 그룹원만", () => {
    expect(peopleInGroup(opts, null).map((p) => p.id)).toEqual(["lead", "multi", "solo"]);
    expect(peopleInGroup(opts, "g1").map((p) => p.id)).toEqual(["multi", "solo"]);
  });
  test("groupsOfUser: 담당자가 있으면 그 사람의 그룹만, 없으면 전체", () => {
    expect(groupsOfUser(opts, "multi").map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(groupsOfUser(opts, "solo").map((g) => g.id)).toEqual(["g1"]);
    expect(groupsOfUser(opts, null).map((g) => g.id)).toEqual(["g1", "g2"]);
  });
  test("describeTarget: 그룹·담당자 이름", () => {
    expect(describeTarget({ groupId: "g1", userId: "solo" }, opts)).toEqual({ group: "백엔드", person: "혼자" });
    expect(describeTarget(NO_TARGET, opts)).toEqual({ group: null, person: null });
    expect(describeTarget({ groupId: "gone", userId: "nobody" }, opts)).toEqual({ group: "삭제된 그룹", person: "프로젝트에 없는 사람" });
  });
});

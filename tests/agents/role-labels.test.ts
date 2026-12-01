import { describe, expect, it } from "vitest";
import { AGENT_ROLES } from "@/lib/agents/profiles";
import { AGENT_ROLE_LABEL, agentAnchorId, agentRoleName } from "@/lib/agents/role-labels";

describe("role-labels", () => {
  it("모든 AgentRole에 이름과 설명이 있다", () => {
    for (const role of AGENT_ROLES) {
      expect(AGENT_ROLE_LABEL[role].name).toBeTruthy();
      expect(AGENT_ROLE_LABEL[role].hint).toBeTruthy();
      expect(agentRoleName(role)).toBe(AGENT_ROLE_LABEL[role].name);
    }
  });
  it("모르는 역할은 그대로 돌려주고, 앵커 id는 agent-<role>", () => {
    expect(agentRoleName("x")).toBe("x");
    expect(agentAnchorId("resolver")).toBe("agent-resolver");
  });
});

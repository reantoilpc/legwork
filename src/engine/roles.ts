import type { AgentOptions } from "./research-review.js";

export type RoleName = "research" | "review" | "integrate";

export type RoleConfig = Required<Pick<AgentOptions, "agentType">> &
	Pick<AgentOptions, "effort">;

export const roles: Record<RoleName, RoleConfig> = {
	research: { agentType: "legwork-researcher", effort: "medium" },
	review: { agentType: "legwork-reviewer", effort: "high" },
	integrate: { agentType: "legwork-integrator", effort: "high" },
};

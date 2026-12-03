export type RoleName = "research" | "review" | "integrate";

export interface RoleConfig {
	/** 對應資料 repo 的 `.claude/agents/<agentType>.md`，該檔 frontmatter 的 model 決定使用的模型。 */
	agentType: string;
	effort?: "low" | "medium" | "high";
}

export const roles: Record<RoleName, RoleConfig> = {
	research: { agentType: "legwork-researcher" },
	review: { agentType: "legwork-reviewer", effort: "high" },
	integrate: { agentType: "legwork-integrator", effort: "high" },
};

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type RoleName, roles } from "./roles.js";

const agentsDir = join(import.meta.dirname, "../../.claude/agents");

/** 取出 frontmatter 的 `key: value` 行；不新增 YAML 套件。 */
function frontmatter(agentType: string): Record<string, string> {
	const source = readFileSync(join(agentsDir, `${agentType}.md`), "utf8");
	// 檔頭 `---` 包住的 frontmatter 區塊內容
	const block = /^---\n([\s\S]*?)\n---/.exec(source)?.[1];
	if (block === undefined) throw new Error(`${agentType}.md 沒有 frontmatter`);
	return Object.fromEntries(
		block
			.split("\n")
			// frontmatter 的一行 `key: value`
			.map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
			.filter((match) => match !== null)
			.map((match) => [match[1] ?? "", match[2] ?? ""]),
	);
}

describe("角色設定", () => {
	it("研究員、審核員、統整員各自指向自己的 agent 類型，研究員用 medium，審核員與統整員維持 high", () => {
		expect(roles).toEqual({
			research: { agentType: "legwork-researcher", effort: "medium" },
			review: { agentType: "legwork-reviewer", effort: "high" },
			integrate: { agentType: "legwork-integrator", effort: "high" },
		});
	});

	it.each([
		["research", "claude-opus-5-5"],
		["review", "claude-opus-5-5"],
		["integrate", "claude-opus-5-5"],
	] as [RoleName, string][])(
		"%s 的 agent 定義檔存在，name 與設定一致，model 是 %s",
		(role, model) => {
			const meta = frontmatter(roles[role].agentType);

			expect(meta.name).toBe(roles[role].agentType);
			expect(meta.model).toBe(model);
			expect(meta.description).toBeTruthy();
			expect(meta).not.toHaveProperty("tools");
		},
	);
});

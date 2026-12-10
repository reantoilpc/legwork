import { describe, expect, it } from "vitest";
import { runWorkflowSource } from "../workflow/vm-harness.js";
import { buildReplayWorkflow } from "./build.js";
import { readReplayInputs } from "./files.js";

const source = await buildReplayWorkflow();

describe("回歸案例的 Workflow 產物", () => {
	it("meta 是純字面常數，名稱為 legwork-replay，階段與 agent 選項用到的相同", () => {
		const meta = /^export const meta = (\{[\s\S]*?\n\});\n/.exec(source)?.[1];
		if (!meta) throw new Error("產物開頭沒有 meta");

		const evaluated = new Function(`return (${meta})`)() as {
			name: string;
			phases: { title: string }[];
		};

		expect(evaluated.name).toBe("legwork-replay");
		expect(evaluated.phases.map((p) => p.title)).toEqual([
			"Review",
			"Integrate",
		]);
	});

	it("內嵌目前的套件與全部案例檔", async () => {
		const { pack, cases } = await readReplayInputs();

		expect(source).toContain(JSON.stringify(pack));
		for (const [id, raw] of Object.entries(cases)) {
			expect(source, id).toContain(JSON.stringify(raw));
		}
	});

	it("不含 import、require、Date.now、Math.random 與不帶參數的 new Date()", () => {
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(source).not.toMatch(/\brequire\(/);
		expect(source).not.toContain("Date.now()");
		expect(source).not.toContain("Math.random()");
		expect(source).not.toContain("new Date()");
	});

	it("在模擬的 Workflow 限制下執行：每個案例各派一個 agent，用的是目前的審核標準", async () => {
		const { pack, cases } = await readReplayInputs();
		const prompts: { prompt: string; label: string }[] = [];
		const logs: string[] = [];

		const result = (await runWorkflowSource(
			source,
			{
				agent: async (prompt, options) => {
					prompts.push({ prompt, label: options.label });
					return null;
				},
				log: (message) => logs.push(message),
			},
			{},
		)) as { agents: number; cases: { caseId: string; passes: number }[] };

		expect(result.agents).toBe(Object.keys(cases).length);
		expect(prompts).toHaveLength(Object.keys(cases).length);
		const sights = (
			pack as { items: { id: string; rubric: string }[] }
		).items.find((item) => item.id === "sights");
		expect(
			prompts.some(({ prompt }) => prompt.includes(sights?.rubric ?? "x")),
		).toBe(true);
		// 假 agent 回傳 null：格式不合格，算失敗
		expect(result.cases.every((c) => c.passes === 0)).toBe(true);
		expect(logs).toHaveLength(Object.keys(cases).length);
	});

	it("不認得的案例 id 在派出 agent 前就失敗", async () => {
		let calls = 0;

		await expect(
			runWorkflowSource(
				source,
				{
					agent: async () => {
						calls++;
						return null;
					},
				},
				{ cases: ["nope"] },
			),
		).rejects.toThrow("nope");
		expect(calls).toBe(0);
	});
});

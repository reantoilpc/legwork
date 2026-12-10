import { describe, expect, it } from "vitest";
import type { AgentOptions } from "../engine/research-review.js";
import type { ReplayData } from "./check.js";
import { runReplay } from "./run.js";
import { integrateCase, pack, reviewCase, verdict } from "./testing.js";

const rejectedVerdict = verdict({
	pass: false,
	checks: [
		{ requirementId: "kid-nap", met: true, evidence: "已確認" },
		{ requirementId: "rain-backup", met: false, evidence: "歇業" },
	],
	fixes: ["雨天備案已歇業"],
});

const data: ReplayData = {
	pack,
	cases: {
		[reviewCase.id]: {
			...reviewCase,
			expectations: [
				{ kind: "outcome", expected: "rejected" },
				{ kind: "manual", note: "讀措辭" },
			],
		},
		[integrateCase.id]: integrateCase,
	},
};

function runtime(
	agent: (prompt: string, options: AgentOptions) => Promise<unknown>,
) {
	const logs: string[] = [];
	return {
		logs,
		runtime: {
			agent,
			parallel: <T>(thunks: (() => Promise<T>)[]) =>
				Promise.all(thunks.map((thunk) => thunk().catch(() => null))),
			log: (message: string) => logs.push(message),
		},
	};
}

describe("回歸案例的執行", () => {
	it("預設跑全部案例各 1 次，回傳通過比例、原始輸出與 manual 備註，每個案例記一行 log", async () => {
		const prompts: string[] = [];
		const { runtime: rt, logs } = runtime(async (prompt, options) => {
			prompts.push(prompt);
			return options.label.startsWith("回歸審核")
				? rejectedVerdict
				: { gaps: [] };
		});

		const result = await runReplay(rt, data, {});

		expect(prompts).toHaveLength(2);
		expect(result.agents).toBe(2);
		const review = result.cases.find(
			(reported) => reported.caseId === "closed-backup",
		);
		expect(review).toMatchObject({
			stage: "review",
			runs: 1,
			passes: 1,
			manual: ["讀措辭"],
			results: [{ run: 1, status: "passed", output: rejectedVerdict }],
		});
		// 統整的輸出缺欄位：格式不合格，算失敗並附原因
		const integrate = result.cases.find(
			(reported) => reported.caseId === "gap-on-closed",
		);
		expect(integrate).toMatchObject({
			runs: 1,
			passes: 0,
			results: [{ status: "invalid-format", output: { gaps: [] } }],
		});
		expect(logs).toHaveLength(2);
		expect(logs[0]).toContain("closed-backup");
		expect(logs[0]).toContain("1/1");
		expect(logs[0]).toContain("另有 1 條待人工判讀");
		expect(logs[1]).not.toContain("待人工判讀");
	});

	it("指定案例與次數：每次各派一個 agent，通過比例照實計算，不符的預期結果列出原因", async () => {
		let calls = 0;
		const { runtime: rt } = runtime(async () => {
			calls++;
			return calls === 2 ? verdict() : rejectedVerdict;
		});

		const result = await runReplay(rt, data, {
			cases: ["closed-backup"],
			runs: 3,
		});

		expect(calls).toBe(3);
		const [only] = result.cases;
		expect(result.cases).toHaveLength(1);
		expect(only).toMatchObject({ runs: 3, passes: 2 });
		expect(only?.results.map((r) => r.status)).toEqual([
			"passed",
			"failed",
			"passed",
		]);
		expect(only?.results[1]).toMatchObject({
			failures: [expect.stringContaining("outcome")],
		});
	});

	it("agent 呼叫失敗的那次算失敗並說明", async () => {
		const { runtime: rt } = runtime(async () => {
			throw new Error("boom");
		});

		const result = await runReplay(rt, data, { cases: ["closed-backup"] });

		expect(result.cases[0]).toMatchObject({
			passes: 0,
			results: [{ status: "agent-failed" }],
		});
	});

	it("不認得的案例 id 或不合格的參數在派出任何 agent 前就丟錯", async () => {
		let calls = 0;
		const { runtime: rt } = runtime(async () => {
			calls++;
			return rejectedVerdict;
		});

		await expect(runReplay(rt, data, { cases: ["nope"] })).rejects.toThrow(
			"nope",
		);
		await expect(runReplay(rt, data, { runs: 0 })).rejects.toThrow("runs");
		await expect(runReplay(rt, data, { runs: 1.5 })).rejects.toThrow("runs");
		await expect(runReplay(rt, data, { cases: [] })).rejects.toThrow("cases");
		await expect(
			runReplay(rt, data, { cases: ["closed-backup", "closed-backup"] }),
		).rejects.toThrow("案例 id 重複：closed-backup");
		await expect(runReplay(rt, data, { extra: 1 })).rejects.toThrow();
		// 非物件的 args：訊息以「Workflow 輸入不合格」開頭，第一條問題指向 args
		await expect(runReplay(rt, data, "x")).rejects.toThrow(
			/^Workflow 輸入不合格：\n- args：/,
		);
		await expect(runReplay(rt, data, { runs: 0 })).rejects.toThrow(
			"- args.runs：",
		);
		expect(calls).toBe(0);
	});

	it("案例檔與套件對不上時在派出任何 agent 前就丟錯", async () => {
		let calls = 0;
		const { runtime: rt } = runtime(async () => {
			calls++;
			return rejectedVerdict;
		});
		const stale: ReplayData = {
			pack,
			cases: { "closed-backup": { ...reviewCase, itemId: "hotels" } },
		};

		await expect(runReplay(rt, stale, {})).rejects.toThrow("hotels");
		expect(calls).toBe(0);
	});
});

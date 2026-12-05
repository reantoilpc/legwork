import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { AgentOptions } from "../engine/research-review.js";
import { type RoleName, roles } from "../engine/roles.js";
import { buildWorkflow, workflowFile } from "./build.js";

function workflowSource(): string {
	return readFileSync(workflowFile, "utf8");
}

const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "小孩每天 13:00 午睡", appliesTo: ["*"] },
		{ id: "kid-menu", text: "餐廳要有兒童餐", appliesTo: ["restaurants"] },
	],
	budget: { amount: 60000, currency: "TWD", covers: "整趟" },
};

const pack: PackDefinition = {
	id: "travel",
	title: "旅行",
	intakeQuestions: [],
	items: [
		{
			id: "sights",
			title: "景點",
			researchBrief: "找景點",
			rubric: "動線合理",
		},
		{
			id: "restaurants",
			title: "餐廳",
			researchBrief: "找餐廳",
			rubric: "可帶小孩",
		},
	],
	integratorRubric: "不衝突",
	outputFormat: "itinerary",
};

const applicable: Record<string, string[]> = {
	sights: ["kid-nap"],
	restaurants: ["kid-nap", "kid-menu"],
};

const integration: IntegrationResult = {
	itinerary: {
		formatVersion: 0,
		generatedAt: "2027-03-20T09:30:00+08:00",
		trip: {
			title: "東京親子遊",
			destination: { name: "東京", countryCode: "JP", timeZone: "Asia/Tokyo" },
			startDate: "2027-03-28",
			endDate: "2027-03-28",
		},
		practicalInfo: [],
		bookings: [],
		todos: [],
		days: [{ date: "2027-03-28", timeline: [] }],
		budgetSummary: {
			low: {
				local: { amount: 150000, currency: "JPY" },
				home: { amount: 30000, currency: "TWD" },
				rateDate: "2027-03-20",
			},
			high: {
				local: { amount: 200000, currency: "JPY" },
				home: { amount: 40000, currency: "TWD" },
				rateDate: "2027-03-20",
			},
			includes: ["門票", "交通", "餐費"],
			basis: "逐筆金額加總，餐費每餐 1,200 日圓估算",
		},
	},
	coveredRequirementIds: ["kid-nap", "kid-menu"],
	gaps: [],
	assumptionSources: [],
};

const validArgs = {
	requirements,
	pack,
	now: "2027-03-20T09:00:00+08:00",
};

function research(itemId: string): ResearchResult {
	return {
		summary: `${itemId} 的研究`,
		entries: [
			{
				name: `${itemId} 的開放時間`,
				detail: "9:00–17:00",
				status: "verified",
				sources: [
					{
						url: "https://example.com/hours?lang=ja",
						retrievedAt: "2027-03-20T09:00:00+08:00",
					},
				],
			},
		],
	};
}

function verdict(
	itemId: string,
	pass: boolean,
	assumptions: string[] = [],
	corrections: string[] = [],
): ReviewVerdict {
	return {
		pass,
		checks: [...(applicable[itemId] ?? []), ...corrections].map(
			(requirementId) => ({
				requirementId,
				met: pass,
				evidence: pass ? "已確認" : "沒有提到",
			}),
		),
		fixes: pass ? [] : ["補上兒童餐的來源"],
		questionsForOwner: pass ? [] : ["可以接受沒有兒童餐嗎"],
		assumptions,
		unobtainable: [],
		suggestions: [],
	};
}

const schemaRoles = [
	[JSON.stringify(toWorkflowSchema("research")), "research"],
	[JSON.stringify(toWorkflowSchema("verdict")), "review"],
	[JSON.stringify(toWorkflowSchema("integration")), "integrate"],
] as const;

/** prompt 中列出的擁有者更正需求 id。 */
function correctionIds(prompt: string): string[] {
	// 需求清單中方括號包住的更正需求 id，例如 [owner-correction-1]
	return [...prompt.matchAll(/\[(owner-correction-\d+)\]/g)].map(
		(match) => match[1] ?? "",
	);
}

/**
 * failing 裡的項目審核一律不通過；其餘照常通過，並附上 assumptions 裡該項目的假設。
 * 審核員與統整員會確認 prompt 中列出的擁有者更正需求。
 */
function fakeAgent(
	failing: string[] = [],
	assumptions: Record<string, string[]> = {},
	extras: Record<string, Partial<ReviewVerdict>> = {},
) {
	const calls: string[] = [];
	const phases = new Set<string | undefined>();
	const dispatched: { role: RoleName | undefined; options: AgentOptions }[] =
		[];
	const agent = async (prompt: string, options: AgentOptions) => {
		calls.push(options.label);
		phases.add(options.phase);
		const schema = JSON.stringify(options.schema);
		const role = schemaRoles.find(([known]) => known === schema)?.[1];
		dispatched.push({ role, options });
		if (role === "integrate") {
			return {
				...integration,
				coveredRequirementIds: [
					...integration.coveredRequirementIds,
					...correctionIds(prompt),
				],
			};
		}
		const itemId = pack.items.find((item) =>
			options.label.includes(item.id),
		)?.id;
		if (!role || !itemId) return null;
		if (role === "research") return research(itemId);
		return {
			...verdict(
				itemId,
				!failing.includes(itemId),
				assumptions[itemId],
				correctionIds(prompt),
			),
			...extras[itemId],
		};
	};
	return { agent, calls, phases, dispatched };
}

/**
 * 模擬 Workflow 執行環境：沒有 Node API（實測確認沒有 URL、structuredClone、TextEncoder），
 * 不能由字串產生程式碼（eval、new Function），讀時鐘與亂數會丟例外。
 * 用獨立的 vm context 執行，限制才不會波及測試框架本身。
 */
async function runWorkflow(
	agent: (prompt: string, options: AgentOptions) => Promise<unknown>,
	args: unknown,
): Promise<unknown> {
	const context = createContext({}, { codeGeneration: { strings: false } });
	runInContext(
		`
		Date.now = () => { throw new Error("Date.now 在 Workflow 中不可用"); };
		Math.random = () => { throw new Error("Math.random 在 Workflow 中不可用"); };
		const RealDate = Date;
		globalThis.Date = new Proxy(RealDate, {
			construct(target, params) {
				if (params.length === 0) throw new Error("new Date() 在 Workflow 中不可用");
				return Reflect.construct(target, params);
			},
			apply() {
				throw new Error("Date() 在 Workflow 中不可用");
			},
		});
		`,
		context,
	);
	// 開頭的 export 關鍵字；包進函式主體時不能有 export
	const body = workflowSource().replace(/^export /, "");
	// 由 vm 編譯而不是在 context 內用 AsyncFunction 建立，才能同時禁止腳本自己由字串產生程式碼
	const script = runInContext(
		`(async function (agent, parallel, pipeline, phase, log, args) {\n${body}\n})`,
		context,
	) as (...values: unknown[]) => Promise<unknown>;
	const parallel = (thunks: (() => Promise<unknown>)[]) =>
		Promise.all(thunks.map((thunk) => thunk().catch(() => null)));
	const unavailable = () => {
		throw new Error("引擎不應使用 pipeline");
	};
	return script(
		agent,
		parallel,
		unavailable,
		() => {},
		() => {},
		args,
	);
}

describe("以 Workflow 執行打包產物", () => {
	it("全部項目通過且統整涵蓋所有需求時回傳行程，用到的階段都列在 meta", async () => {
		const { agent, phases } = fakeAgent();

		const result = await runWorkflow(agent, validArgs);

		expect(result).toMatchObject({
			status: "ready",
			itinerary: integration.itinerary,
			stats: {
				agents: 5,
				wastedAgents: 0,
				integrations: 1,
				items: [
					{ itemId: "sights", status: "passed", totalRounds: 1, agents: 2 },
					{
						itemId: "restaurants",
						status: "passed",
						totalRounds: 1,
						agents: 2,
					},
				],
				information: { verified: 0, inferred: 0, unconfirmed: 0 },
			},
		});
		const declared = parseMeta().phases.map((phase) => phase.title);
		expect([...phases].sort()).toEqual([...declared].sort());
	});

	it("打包產物派出的 agent 帶著角色設定中的 agentType 與 effort", async () => {
		const { agent, dispatched } = fakeAgent();

		await runWorkflow(agent, validArgs);

		for (const roleName of ["research", "review", "integrate"] as const) {
			const sent = dispatched.filter((entry) => entry.role === roleName);
			expect(sent.length).toBeGreaterThan(0);
			for (const { options } of sent) {
				expect(options.agentType).toBe(roles[roleName].agentType);
				expect(options.effort).toBe(roles[roleName].effort);
			}
		}
	});

	it("審核員附上假設時照樣通過，規劃結果列出假設與影響的項目", async () => {
		const { agent } = fakeAgent([], { restaurants: ["飯店在東京站附近"] });

		const result = await runWorkflow(agent, validArgs);

		expect(result).toMatchObject({
			status: "ready",
			assumptions: [
				{
					id: "restaurants-a1",
					text: "飯店在東京站附近",
					affects: ["restaurants"],
				},
			],
		});
	});

	it("只剩查不到與補充建議時照樣通過，查不到列進假設，補充建議加進行前待辦", async () => {
		const { agent } = fakeAgent(
			[],
			{},
			{
				sights: {
					unobtainable: [
						{ text: "公園開放時間", triedSources: ["區公所官網"] },
					],
					suggestions: ["補上門票價格"],
				},
			},
		);

		const result = (await runWorkflow(agent, validArgs)) as {
			status: string;
			assumptions: { id: string; affects: string[] }[];
			itinerary: { todos: { id: string; title: string }[] };
		};

		expect(result.status).toBe("ready");
		expect(result.assumptions).toMatchObject([
			{ id: "sights-a1", affects: ["sights"] },
		]);
		expect(result.itinerary.todos).toMatchObject([
			{ id: "sights-s1", title: "補上門票價格" },
		]);
	});

	it("擁有者修正假設時只重跑受影響的項目，並重新統整", async () => {
		const first = fakeAgent([], { restaurants: ["飯店在東京站附近"] });
		const ready = (await runWorkflow(first.agent, validArgs)) as {
			items: unknown[];
			assumptions: unknown[];
		};
		const { agent, calls } = fakeAgent();

		const result = await runWorkflow(agent, {
			...validArgs,
			revise: {
				previous: { items: ready.items, assumptions: ready.assumptions },
				corrections: [
					{ assumptionId: "restaurants-a1", correction: "飯店在新宿" },
				],
			},
		});

		expect(result).toMatchObject({
			status: "ready",
			assumptions: [],
			stats: {
				agents: 3,
				items: [
					{ itemId: "sights", reused: true, totalRounds: 0, agents: 0 },
					{ itemId: "restaurants", reused: false, totalRounds: 1, agents: 2 },
				],
			},
		});
		expect(calls).toEqual([
			"研究：餐廳（restaurants）第 1 輪",
			"審核：餐廳（restaurants）第 1 輪",
			"統整：第 1 次",
		]);
	});

	it("回答卡住的問題後接續規劃，只重跑卡住的項目，沿用已通過的項目", async () => {
		const first = fakeAgent(["restaurants"]);
		const stuck = (await runWorkflow(first.agent, validArgs)) as {
			status: string;
			items: { status: string; researchedAt: string }[];
		};
		expect(stuck.status).toBe("needs-owner-input");
		expect(stuck.items[0]?.researchedAt).toBe(validArgs.now);
		const { agent, calls } = fakeAgent();

		const result = await runWorkflow(agent, {
			...validArgs,
			now: "2027-03-21T09:00:00+08:00",
			resume: {
				requirements,
				items: stuck.items.filter((item) => item.status === "passed"),
			},
		});

		expect(result).toMatchObject({
			status: "ready",
			resume: { status: "resumed", rerun: ["restaurants"] },
			stats: {
				agents: 3,
				items: [
					{ itemId: "sights", reused: true, agents: 0 },
					{ itemId: "restaurants", reused: false, agents: 2 },
				],
			},
		});
		expect(calls).toEqual([
			"研究：餐廳（restaurants）第 1 輪",
			"審核：餐廳（restaurants）第 1 輪",
			"統整：第 1 次",
		]);
	});

	it("接續時沿用的項目研究時間已超過 14 天，整份重新規劃", async () => {
		const first = fakeAgent(["restaurants"]);
		const stuck = (await runWorkflow(first.agent, validArgs)) as {
			items: { status: string }[];
		};
		const { agent, calls } = fakeAgent();

		const result = await runWorkflow(agent, {
			...validArgs,
			now: "2027-04-04T09:00:00+08:00",
			resume: {
				requirements,
				items: stuck.items.filter((item) => item.status === "passed"),
			},
		});

		expect(result).toMatchObject({
			status: "ready",
			resume: {
				status: "expired",
				stale: [{ itemId: "sights", researchedAt: validArgs.now }],
			},
		});
		expect(calls).toHaveLength(5);
	});

	it("有項目一直審核不通過、沒有進展時提早停，回傳需要擁有者回答的問題", async () => {
		const { agent } = fakeAgent(["restaurants"]);

		const result = await runWorkflow(agent, validArgs);

		expect(result).toMatchObject({
			status: "needs-owner-input",
			stuck: [
				{
					itemId: "restaurants",
					stopReason: "no-progress",
					questions: ["可以接受沒有兒童餐嗎"],
					problems: ["補上兒童餐的來源"],
				},
			],
			stats: {
				agents: 6,
				wastedAgents: 4,
				integrations: 0,
				items: [
					{ itemId: "sights", status: "passed", agents: 2 },
					{
						itemId: "restaurants",
						status: "stuck",
						totalRounds: 2,
						agents: 4,
						stopReason: "no-progress",
					},
				],
				information: null,
			},
		});
	});

	it("agent 數量撞到上限時停止並回報", async () => {
		const { agent, calls } = fakeAgent();

		const result = await runWorkflow(agent, {
			...validArgs,
			limits: { maxAgents: 3 },
		});

		expect(result).toMatchObject({
			status: "agent-limit-reached",
			stats: { agents: 3, integrations: 0, information: null },
		});
		expect(result).not.toHaveProperty("agentsUsed");
		expect(calls).toHaveLength(3);
	});

	it.each([
		["缺少需求清單", { pack, now: validArgs.now }, "args.requirements"],
		[
			"套件不合格",
			{ ...validArgs, pack: { ...pack, items: [] } },
			"args.pack.items",
		],
		[
			"現在時間沒有時區",
			{ ...validArgs, now: "2027-03-20T09:00:00" },
			"args.now",
		],
		[
			"上限不是正整數",
			{ ...validArgs, limits: { maxAgents: 0 } },
			"args.limits.maxAgents",
		],
		["沒有傳入 args", undefined, "args："],
		[
			"修正的上次結果不合格",
			{
				...validArgs,
				revise: {
					previous: {
						items: [
							{
								itemId: "sights",
								status: "passed",
								rounds: 1,
								researchedAt: validArgs.now,
								research: research("sights"),
								verdict: { pass: true },
								assumptions: [],
								suggestions: [],
							},
						],
						assumptions: [],
					},
					corrections: [{ assumptionId: "sights-a1", correction: "改去新宿" }],
				},
			},
			"args.revise.previous.items.0.verdict.checks",
		],
		[
			"更正的假設不在上次結果中",
			{
				...validArgs,
				revise: {
					previous: { items: [], assumptions: [] },
					corrections: [{ assumptionId: "sights-a1", correction: "改去新宿" }],
				},
			},
			"args.revise.corrections.0.assumptionId",
		],
		[
			"接續的上次需求清單不合格",
			{
				...validArgs,
				resume: {
					requirements: { ...requirements, requirements: [] },
					items: [],
				},
			},
			"args.resume.requirements.requirements",
		],
		[
			"接續的上次項目研究時間沒有時區",
			{
				...validArgs,
				resume: {
					requirements,
					items: [
						{
							itemId: "sights",
							status: "passed",
							rounds: 1,
							researchedAt: "2027-03-19T09:00:00",
							research: research("sights"),
							verdict: verdict("sights", true),
							assumptions: [],
							suggestions: [],
						},
					],
				},
			},
			"args.resume.items.0.researchedAt",
		],
		[
			"同時接續規劃與修正假設",
			{
				...validArgs,
				resume: { requirements, items: [] },
				revise: {
					previous: { items: [], assumptions: [] },
					corrections: [],
				},
			},
			"args.resume：resume 不能與 revise 同時使用",
		],
		[
			"接續的上次項目不合格",
			{
				...validArgs,
				resume: {
					requirements,
					items: [
						{
							itemId: "sights",
							status: "passed",
							rounds: 1,
							researchedAt: validArgs.now,
							research: research("sights"),
							verdict: { pass: true },
							assumptions: [],
							suggestions: [],
						},
					],
				},
			},
			"args.resume.items.0.verdict.checks",
		],
		[
			"接續的上次項目不在套件中",
			{
				...validArgs,
				resume: {
					requirements,
					items: [
						{
							itemId: "tickets",
							status: "passed",
							rounds: 1,
							researchedAt: validArgs.now,
							research: research("tickets"),
							verdict: verdict("sights", true),
							assumptions: [],
							suggestions: [],
						},
					],
				},
			},
			"args.resume.items.0.itemId",
		],
	])("%s時丟出列出問題的錯誤，且不派 agent", async (_case, args, path) => {
		const { agent, calls } = fakeAgent();

		await expect(runWorkflow(agent, args)).rejects.toThrow(path);
		expect(calls).toHaveLength(0);
	});
});

/** 把開頭的 meta 字面轉成 JSON 解析；有變數、呼叫或樣板字串時 JSON 解析會失敗。 */
function parseMeta(): { name: string; phases: { title: string }[] } {
	const source = workflowSource();
	const literal = source.slice(
		"export const meta = ".length,
		source.indexOf("\n};\n") + 2,
	);
	const json = literal
		// 行首未加引號的屬性名稱
		.replace(/^(\s*)([A-Za-z_$][\w$]*):/gm, '$1"$2":')
		// 同一行內接在 { 或 , 後面、未加引號的屬性名稱
		.replace(/([{,]\s*)([A-Za-z_$][\w$]*):/g, '$1"$2":')
		// 物件或陣列結尾前多餘的逗號
		.replace(/,(\s*[}\]])/g, "$1");
	return JSON.parse(json);
}

describe("打包產物符合 Workflow 腳本規則", () => {
	it("開頭是純字面的 meta", () => {
		expect(workflowSource().startsWith("export const meta = {")).toBe(true);
		expect(parseMeta()).toMatchObject({ name: "legwork-plan" });
	});

	it.each([
		// 行首的 import 敘述
		["import 敘述", /^\s*import\s/m],
		// 動態 import(...)
		["動態 import", /\bimport\s*\(/],
		// require(...) 呼叫
		["require", /\brequire\s*\(/],
		// Date.now 的引用
		["Date.now", /\bDate\.now\b/],
		// Math.random 的引用
		["Math.random", /\bMath\.random\b/],
		// 不帶參數的 new Date() 或省略括號的 new Date
		["無參數的 new Date", /\bnew Date\s*(\(\s*\)|[^\s(])/],
	])("不含 %s", (_name, pattern) => {
		expect(workflowSource()).not.toMatch(pattern);
	});

	it("與目前原始碼重新打包的結果一致（改了原始碼要重跑 npm run build:workflow）", async () => {
		expect(await buildWorkflow()).toBe(workflowSource());
	});
});

import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import {
	type AgentOptions,
	defaultLimits,
	type ResearchReviewInput,
	runResearchReview,
	type WorkflowRuntime,
} from "./research-review.js";
import type { RoleName } from "./roles.js";

const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "小孩每天 13:00 午睡", appliesTo: ["*"] },
		{ id: "kid-menu", text: "餐廳要有兒童餐", appliesTo: ["restaurants"] },
	],
	budget: { amount: 300000, currency: "JPY", covers: "整趟" },
};

const pack: PackDefinition = {
	id: "travel",
	title: "旅行",
	intakeQuestions: [],
	items: [
		{
			id: "attractions",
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

const baseInput: ResearchReviewInput = {
	requirements,
	pack,
	now: "2027-01-20T09:00:00+08:00",
};

const applicable: Record<string, string[]> = {
	attractions: ["kid-nap"],
	restaurants: ["kid-nap", "kid-menu"],
};

const research: ResearchResult = { summary: "研究摘要", entries: [] };

function passing(itemId: string): ReviewVerdict {
	return {
		pass: true,
		checks: (applicable[itemId] ?? []).map((requirementId) => ({
			requirementId,
			met: true,
			evidence: "已確認",
		})),
		fixes: [],
		questionsForOwner: [],
		assumptions: [],
		unobtainable: [],
		suggestions: [],
	};
}

function failing(
	itemId: string,
	extra: Partial<ReviewVerdict> = {},
): ReviewVerdict {
	return {
		pass: false,
		checks: (applicable[itemId] ?? []).map((requirementId) => ({
			requirementId,
			met: false,
			evidence: "沒有提到",
		})),
		fixes: ["補上營業時間的來源"],
		questionsForOwner: [],
		assumptions: [],
		unobtainable: [],
		suggestions: [],
		...extra,
	};
}

/**
 * 需求都已達成、只剩阻擋問題，程式無法判斷進展而照常重查到輪數上限；
 * 每輪阻擋問題少一條，最後一輪只剩「補上營業時間的來源」。
 */
function improving(itemId: string, rounds: number): ReviewVerdict[] {
	return Array.from({ length: rounds }, (_, index) =>
		failing(itemId, {
			checks: passing(itemId).checks,
			fixes: [
				...Array.from(
					{ length: rounds - index - 1 },
					(_, n) => `第 ${index + 1} 輪的修正 ${n + 1}`,
				),
				"補上營業時間的來源",
			],
		}),
	);
}

type Reply = unknown | (() => Promise<unknown>);

/** 每個項目、每種角色依序回傳預先寫好的結果；用完就重複最後一個。 */
interface Script {
	research?: Record<string, Reply[]>;
	review?: Record<string, Reply[]>;
}

const researchSchema = JSON.stringify(toWorkflowSchema("research"));
const verdictSchema = JSON.stringify(toWorkflowSchema("verdict"));

function fakeAgent(script: Script) {
	const calls: { role: Exclude<RoleName, "integrate">; itemId: string }[] = [];
	const prompts: { role: Exclude<RoleName, "integrate">; prompt: string }[] =
		[];
	const agent = async (prompt: string, options: AgentOptions) => {
		const schema = JSON.stringify(options.schema);
		const role =
			schema === researchSchema
				? "research"
				: schema === verdictSchema
					? "review"
					: undefined;
		if (!role) throw new Error(`未預期的 schema：${options.label}`);
		const itemId = pack.items.find((item) =>
			options.label.includes(item.id),
		)?.id;
		if (!itemId) throw new Error(`label 沒有標出研究項目：${options.label}`);
		const nth = calls.filter(
			(call) => call.role === role && call.itemId === itemId,
		).length;
		calls.push({ role, itemId });
		prompts.push({ role, prompt });
		const replies =
			script[role]?.[itemId] ??
			(role === "research" ? [research] : [passing(itemId)]);
		const reply = replies[Math.min(nth, replies.length - 1)];
		return typeof reply === "function" ? reply() : reply;
	};
	return { agent, calls, prompts };
}

// 與 Workflow 相同：thunk 丟出的例外被吞成 null
const parallel: WorkflowRuntime["parallel"] = (thunks) =>
	Promise.all(thunks.map((thunk) => thunk().catch(() => null)));

function runtime(script: Script = {}) {
	const fake = fakeAgent(script);
	const run = (input: Partial<ResearchReviewInput> = {}) =>
		runResearchReview(
			{ agent: fake.agent, parallel, log: () => {} },
			{ ...baseInput, ...input },
		);
	return { run, calls: fake.calls, prompts: fake.prompts };
}

function item(
	result: Awaited<ReturnType<typeof runResearchReview>>,
	itemId: string,
) {
	const found = result.items.find((outcome) => outcome.itemId === itemId);
	if (!found) throw new Error(`結果裡沒有 ${itemId}`);
	return found;
}

describe("研究與審核迴圈", () => {
	it("每個研究項目都經過研究與審核，全部通過時狀態為全部通過", async () => {
		const { run, calls } = runtime();

		const result = await run();

		expect(result.status).toBe("all-passed");
		expect(result.agentsUsed).toBe(4);
		for (const { id } of pack.items) {
			expect(item(result, id)).toMatchObject({ status: "passed", rounds: 1 });
			expect(calls).toContainEqual({ role: "research", itemId: id });
			expect(calls).toContainEqual({ role: "review", itemId: id });
		}
	});

	it("審核員附上假設仍可通過，通過的項目帶著依項目編號的假設", async () => {
		const { run } = runtime({
			review: {
				restaurants: [
					{
						...passing("restaurants"),
						assumptions: ["飯店在東京站附近", "13:00 前到飯店即可"],
					},
				],
			},
		});

		const result = await run();

		expect(result.status).toBe("all-passed");
		expect(item(result, "restaurants")).toMatchObject({
			status: "passed",
			assumptions: [
				{ id: "restaurants-a1", text: "飯店在東京站附近" },
				{ id: "restaurants-a2", text: "13:00 前到飯店即可" },
			],
		});
		expect(item(result, "attractions")).toMatchObject({ assumptions: [] });
	});

	it("不通過時重查，第 2 輪通過就停止", async () => {
		const { run, calls } = runtime({
			review: { restaurants: [failing("restaurants"), passing("restaurants")] },
		});

		const result = await run();

		expect(result.status).toBe("all-passed");
		expect(item(result, "restaurants")).toMatchObject({
			status: "passed",
			rounds: 2,
		});
		expect(calls.filter((call) => call.itemId === "restaurants")).toHaveLength(
			4,
		);
	});

	it("預設輪數上限仍不通過就標為卡住，結果狀態為需要擁有者回答且沒有行程", async () => {
		const { run, calls } = runtime({
			review: {
				restaurants: improving("restaurants", defaultLimits.maxRounds),
			},
		});

		const result = await run();

		expect(result.status).toBe("needs-owner-input");
		expect(Object.keys(result).sort()).toEqual([
			"agentsUsed",
			"items",
			"status",
			"stuck",
		]);
		expect(item(result, "restaurants")).toMatchObject({
			status: "stuck",
			rounds: defaultLimits.maxRounds,
			stopReason: "max-rounds",
		});
		expect(item(result, "attractions").status).toBe("passed");
		expect(
			calls.filter(
				(call) => call.itemId === "restaurants" && call.role === "research",
			),
		).toHaveLength(defaultLimits.maxRounds);
	});

	it.each([1, 5])("重查上限可由呼叫端調整為 %i 輪", async (maxRounds) => {
		const { run, calls } = runtime({
			review: { restaurants: improving("restaurants", maxRounds) },
		});

		const result = await run({ limits: { maxRounds } });

		expect(item(result, "restaurants")).toMatchObject({
			status: "stuck",
			rounds: maxRounds,
		});
		expect(
			calls.filter(
				(call) => call.itemId === "restaurants" && call.role === "review",
			),
		).toHaveLength(maxRounds);
	});

	describe("沒有進展時提早停", () => {
		const researchRounds = (calls: { role: string; itemId: string }[]) =>
			calls.filter(
				(call) => call.itemId === "restaurants" && call.role === "research",
			).length;

		it("連續兩輪合格審核結果的沒達成需求完全相同時，停止重查並標明沒有進展", async () => {
			const { run, calls } = runtime({
				review: { restaurants: [failing("restaurants")] },
			});

			const result = await run({ limits: { maxRounds: 3 } });

			expect(result.status).toBe("needs-owner-input");
			expect(item(result, "restaurants")).toMatchObject({
				status: "stuck",
				rounds: 2,
				stopReason: "no-progress",
				problems: ["補上營業時間的來源"],
			});
			expect(researchRounds(calls)).toBe(2);
		});

		const kidMenuMet: ReviewVerdict = {
			...failing("restaurants"),
			checks: failing("restaurants").checks.map((check) =>
				check.requirementId === "kid-menu" ? { ...check, met: true } : check,
			),
		};
		it.each([
			[
				"上一輪沒達成的需求有一條變成達成",
				[failing("restaurants"), kidMenuMet],
			],
			[
				"需求變成達成，即使阻擋問題變多",
				[
					failing("restaurants"),
					{ ...kidMenuMet, fixes: ["補上營業時間的來源", "補上地址"] },
				],
			],
			[
				"上一輪需求都已達成、只剩阻擋問題（無從比較進展）",
				[
					failing("restaurants", { checks: passing("restaurants").checks }),
					failing("restaurants", { checks: passing("restaurants").checks }),
				],
			],
		] satisfies [string, ReviewVerdict[]][])(
			"%s時照常重查到輪數上限",
			async (_case, rounds) => {
				const { run, calls } = runtime({
					review: { restaurants: [...rounds, kidMenuMet] },
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(researchRounds(calls)).toBe(3);
				expect(item(result, "restaurants")).toMatchObject({
					status: "stuck",
					rounds: 3,
					stopReason: "max-rounds",
				});
			},
		);

		it.each([
			["研究員", { research: { restaurants: [research, null, research] } }],
			[
				"審核員",
				{
					review: {
						restaurants: [failing("restaurants"), null, failing("restaurants")],
					},
				},
			],
		] satisfies [string, Script][])(
			"中間一輪%s沒有回傳合格結果時，那一輪不參與比較，下一輪沒有比較基準而照常重查",
			async (_case, script) => {
				const { run, calls } = runtime({
					review: { restaurants: [failing("restaurants")] },
					...script,
				});

				const result = await run({ limits: { maxRounds: 4 } });

				// 第 3 輪沒有基準；第 4 輪與第 3 輪比較時已用完輪數
				expect(researchRounds(calls)).toBe(4);
				expect(item(result, "restaurants")).toMatchObject({
					stopReason: "max-rounds",
				});
			},
		);

		it("出現新的沒達成需求時，代表安排改了，照常重查（沙箱第二次實跑的情境）", async () => {
			const onlyKidMenuUnmet: ReviewVerdict = {
				...failing("restaurants"),
				checks: failing("restaurants").checks.map((check) =>
					check.requirementId === "kid-nap" ? { ...check, met: true } : check,
				),
			};
			const { run, calls } = runtime({
				review: {
					restaurants: [onlyKidMenuUnmet, failing("restaurants")],
				},
			});

			const result = await run({ limits: { maxRounds: 3 } });

			expect(researchRounds(calls)).toBe(3);
			expect(item(result, "restaurants")).toMatchObject({
				stopReason: "max-rounds",
			});
		});

		it("阻擋問題變少但沒有需求變成達成時，仍算沒有進展", async () => {
			const { run, calls } = runtime({
				review: {
					restaurants: [
						failing("restaurants", {
							fixes: ["補上營業時間的來源", "補上地址", "補上公休日"],
						}),
						failing("restaurants"),
					],
				},
			});

			const result = await run({ limits: { maxRounds: 3 } });

			expect(researchRounds(calls)).toBe(2);
			expect(item(result, "restaurants")).toMatchObject({
				stopReason: "no-progress",
			});
		});

		it("最後一輪沒有進展時算輪數用完，不算提早停", async () => {
			const { run } = runtime({
				review: { restaurants: [failing("restaurants")] },
			});

			const result = await run({ limits: { maxRounds: 2 } });

			expect(item(result, "restaurants")).toMatchObject({
				rounds: 2,
				stopReason: "max-rounds",
			});
		});
	});

	describe("需求的達成要靠官方沒公布的資訊（#78）", () => {
		it("所有需求達成、有查不到的資訊、沒有 fixes 時第 1 輪就通過，查不到的轉成待確認假設", async () => {
			const { run } = runtime({
				review: {
					restaurants: [
						{
							...passing("restaurants"),
							unobtainable: [
								{
									text: "上野動物園東西園之間的坡道沒有公布",
									triedSources: ["上野動物園官網", "東京メトロ官網"],
								},
							],
						},
					],
				},
			});

			const result = await run();

			expect(result.status).toBe("all-passed");
			expect(item(result, "restaurants")).toMatchObject({
				status: "passed",
				rounds: 1,
				assumptions: [
					{
						id: "restaurants-a1",
						text: expect.stringContaining("上野動物園東西園之間的坡道沒有公布"),
						unobtainable: true,
					},
				],
			});
		});

		it("有需求判沒達成時，即使同時有查不到的資訊也不通過、會重查", async () => {
			const { run, calls } = runtime({
				review: {
					restaurants: [
						failing("restaurants", {
							unobtainable: [
								{ text: "園內坡道沒有公布", triedSources: ["官網"] },
							],
						}),
						passing("restaurants"),
					],
				},
			});

			const result = await run();

			expect(item(result, "restaurants")).toMatchObject({
				status: "passed",
				rounds: 2,
			});
			expect(
				calls.filter(
					(call) => call.role === "research" && call.itemId === "restaurants",
				),
			).toHaveLength(2);
		});

		it("審核員提示詞要求依需求的退路判斷、沒退路時標待確認，並保留違反需求仍判沒達成的例外", async () => {
			const { run, prompts } = runtime();

			await run();

			const prompt = prompts.find((call) => call.role === "review")?.prompt;
			expect(prompt).toContain("官方沒公布");
			expect(prompt).toContain("退路");
			expect(prompt).toContain("met: true");
			expect(prompt).toContain("待確認");
			expect(prompt).toContain("明確違反需求");
			expect(prompt).toContain("met: false");
			expect(prompt).toContain("逐段查出");
		});

		it("研究員提示詞要求寫明試過的來源、標 inferred，並照需求的退路安排而不放棄排程", async () => {
			const { run, prompts } = runtime();

			await run();

			const prompt = prompts.find((call) => call.role === "research")?.prompt;
			expect(prompt).toContain("官方沒公布");
			expect(prompt).toContain("試過");
			expect(prompt).toContain("inferred");
			expect(prompt).toContain("退路");
			expect(prompt).toContain("放棄排程");
		});
	});

	it("審核員自稱通過但漏檢某條只適用該項目的需求時，判為不通過", async () => {
		const skipsKidMenu: ReviewVerdict = {
			...passing("restaurants"),
			checks: passing("restaurants").checks.filter(
				(check) => check.requirementId !== "kid-menu",
			),
		};
		const { run } = runtime({ review: { restaurants: [skipsKidMenu] } });

		const result = await run({ limits: { maxRounds: 1 } });

		expect(result.status).toBe("needs-owner-input");
		expect(item(result, "restaurants").status).toBe("stuck");
	});

	it("審核員漏檢適用全部項目（*）的需求時，判為不通過", async () => {
		const noChecks: ReviewVerdict = { ...passing("attractions"), checks: [] };
		const { run } = runtime({ review: { attractions: [noChecks] } });

		const result = await run({ limits: { maxRounds: 1 } });

		expect(item(result, "attractions").status).toBe("stuck");
	});

	it("審核結果裡同一條需求同時有符合與不符合的檢查時，視為格式不符而判為不通過", async () => {
		const contradictory: ReviewVerdict = {
			...passing("restaurants"),
			checks: [
				...passing("restaurants").checks,
				{ requirementId: "kid-menu", met: false, evidence: "菜單沒有兒童餐" },
			],
		};
		const { run } = runtime({ review: { restaurants: [contradictory] } });

		const result = await run({ limits: { maxRounds: 1 } });

		expect(result.status).toBe("needs-owner-input");
		expect(item(result, "restaurants")).toMatchObject({
			status: "stuck",
			lastAttempt: { verdict: null },
		});
	});

	it.each([
		["研究員沒有回傳", { research: { restaurants: [null] } }],
		[
			"研究員輸出不符格式",
			{ research: { restaurants: [{ summary: "缺 entries" }] } },
		],
		["審核員沒有回傳", { review: { restaurants: [null] } }],
		[
			"審核員輸出不符格式",
			{ review: { restaurants: [{ ...passing("restaurants"), fixes: "x" }] } },
		],
	] satisfies [string, Script][])("%s時判為不通過", async (_case, script) => {
		const { run } = runtime(script);

		const result = await run({ limits: { maxRounds: 2 } });

		expect(result.status).toBe("needs-owner-input");
		expect(item(result, "restaurants")).toMatchObject({
			status: "stuck",
			rounds: 2,
		});
	});

	it("每個 agent 的 label 都包含它所屬研究項目的 id", async () => {
		for (const only of pack.items) {
			const labels: string[] = [];
			await runResearchReview(
				{
					agent: async (_prompt, options) => {
						labels.push(options.label);
						return JSON.stringify(options.schema) === researchSchema
							? research
							: failing(only.id);
					},
					parallel,
					log: () => {},
				},
				{
					...baseInput,
					pack: { ...pack, items: [only] },
					limits: { maxRounds: 2 },
				},
			);

			expect(labels).toHaveLength(4);
			for (const label of labels) expect(label).toContain(only.id);
		}
	});

	describe("卡住項目要問擁有者的問題與失敗原因", () => {
		function stuckOf(result: Awaited<ReturnType<typeof runResearchReview>>) {
			if (result.status !== "needs-owner-input") {
				throw new Error(`預期需要擁有者回答，實際為 ${result.status}`);
			}
			return result.stuck;
		}

		it("問題收集各輪審核員列出的 questionsForOwner，失敗原因用最後一輪的修正意見，只列卡住的項目", async () => {
			const { run } = runtime({
				review: {
					restaurants: [
						failing("restaurants", { questionsForOwner: ["第一輪的問題"] }),
						failing("restaurants", {
							questionsForOwner: ["可以接受排隊 30 分鐘嗎？"],
						}),
					],
				},
			});

			const result = await run({ limits: { maxRounds: 2 } });

			expect(stuckOf(result)).toEqual([
				{
					itemId: "restaurants",
					stopReason: "max-rounds",
					questions: ["第一輪的問題", "可以接受排隊 30 分鐘嗎？"],
					problems: ["補上營業時間的來源"],
				},
			]);
		});

		it("審核員沒有列問題時，問題為空，失敗原因是最後一輪的修正意見", async () => {
			const { run } = runtime({
				review: {
					restaurants: [
						failing("restaurants", { fixes: ["第一輪的修正"] }),
						failing("restaurants", { fixes: ["找不到兒童餐的資料"] }),
					],
				},
			});

			const result = await run({ limits: { maxRounds: 2 } });

			expect(stuckOf(result)).toEqual([
				{
					itemId: "restaurants",
					stopReason: "max-rounds",
					questions: [],
					problems: ["找不到兒童餐的資料"],
				},
			]);
		});

		it.each([
			[
				"研究員沒有回傳",
				{ research: { restaurants: [null] } },
				["研究員沒有回傳符合格式的研究結果"],
			],
			[
				"審核員沒有回傳",
				{ review: { restaurants: [null] } },
				["審核員沒有回傳符合格式的審核結果"],
			],
			[
				"審核員漏檢需求且沒有修正意見",
				{
					review: {
						restaurants: [
							{
								...passing("restaurants"),
								checks: passing("restaurants").checks.slice(0, 1),
							},
						],
					},
				},
				["以下需求沒有被確認符合：餐廳要有兒童餐"],
			],
			[
				"審核員判不通過、逐條都符合卻沒有修正意見",
				{
					review: {
						restaurants: [{ ...passing("restaurants"), pass: false }],
					},
				},
				["審核員判定不通過，但沒有說明原因或修正意見"],
			],
		] satisfies [string, Script, string[]][])(
			"%s時，失敗原因說明情況，不當成要問擁有者的問題",
			async (_case, script, expected) => {
				const { run } = runtime(script);

				const result = await run({ limits: { maxRounds: 1 } });

				expect(stuckOf(result)).toEqual([
					{
						itemId: "restaurants",
						stopReason: "max-rounds",
						questions: [],
						problems: expected,
					},
				]);
			},
		);

		const [first, second, third] = improving("restaurants", 3);
		const earlierRounds = [
			{ ...first, questionsForOwner: ["較早的問題"] },
			{ ...second, questionsForOwner: ["最近的問題"] },
			third,
		];
		it.each([
			[
				"審核員沒有回傳",
				{ review: { restaurants: [...earlierRounds, null] } },
				"審核員沒有回傳符合格式的審核結果",
			],
			[
				"研究員沒有回傳",
				{
					research: { restaurants: [research, research, research, null] },
					review: { restaurants: earlierRounds },
				},
				"研究員沒有回傳符合格式的研究結果",
			],
		] satisfies [string, Script, string][])(
			"最後一輪%s時，仍保留之前各輪的 questionsForOwner，失敗原因是最後一輪的",
			async (_case, script, expectedProblem) => {
				const { run } = runtime(script);

				const result = await run({ limits: { maxRounds: 4 } });

				expect(stuckOf(result)).toEqual([
					{
						itemId: "restaurants",
						stopReason: "max-rounds",
						questions: ["較早的問題", "最近的問題"],
						problems: [expectedProblem],
					},
				]);
			},
		);

		it("各輪不同的 questionsForOwner 依出現順序都保留，重複的只出現一次", async () => {
			const { run } = runtime({
				review: {
					restaurants: [
						{ ...first, questionsForOwner: ["預算可以超支嗎？"] },
						{
							...second,
							questionsForOwner: [
								"可以接受排隊 30 分鐘嗎？",
								"預算可以超支嗎？",
							],
						},
						{ ...third, questionsForOwner: ["預算可以超支嗎？", "要訂位嗎？"] },
					],
				},
			});

			const result = await run({ limits: { maxRounds: 3 } });

			expect(stuckOf(result)).toEqual([
				{
					itemId: "restaurants",
					stopReason: "max-rounds",
					questions: [
						"預算可以超支嗎？",
						"可以接受排隊 30 分鐘嗎？",
						"要訂位嗎？",
					],
					problems: ["補上營業時間的來源"],
				},
			]);
		});

		it("研究流程丟出非上限的例外時，項目卡住，失敗原因說明異常中止，沒有要問擁有者的問題", async () => {
			const { run } = runtime({
				research: {
					restaurants: [
						async () => {
							throw new Error("網路中斷");
						},
					],
				},
			});

			const result = await run();

			expect(item(result, "restaurants")).toMatchObject({
				status: "stuck",
				stopReason: "aborted",
				questions: [],
				problems: ["研究流程異常中止，請重新規劃這個項目"],
			});
			expect(stuckOf(result)).toEqual([
				{
					itemId: "restaurants",
					stopReason: "aborted",
					questions: [],
					problems: ["研究流程異常中止，請重新規劃這個項目"],
				},
			]);
		});
	});

	describe("審核員判通過但內容與通過不一致時，改當不通過讀取，不丟掉審核內容", () => {
		it.each([
			[
				"附上修正意見",
				{ ...passing("restaurants"), fixes: ["補上兒童餐的官方來源"] },
				["補上兒童餐的官方來源"],
			],
			[
				"有需求判為不符合",
				{
					...passing("restaurants"),
					checks: passing("restaurants").checks.map((check) =>
						check.requirementId === "kid-menu"
							? { ...check, met: false }
							: check,
					),
				},
				["以下需求沒有被確認符合：餐廳要有兒童餐"],
			],
		] satisfies [string, ReviewVerdict, string[]][])(
			"%s時，失敗原因取自審核內容",
			async (_case, inconsistent, expected) => {
				const { run } = runtime({ review: { restaurants: [inconsistent] } });

				const result = await run({ limits: { maxRounds: 1 } });

				expect(item(result, "restaurants")).toMatchObject({
					status: "stuck",
					problems: expected,
					lastAttempt: { verdict: { pass: false } },
				});
			},
		);
	});

	describe("審核只剩要問擁有者的問題時", () => {
		const question = "飯店在哪一區？";
		const researchCalls = (calls: { role: string; itemId: string }[]) =>
			calls.filter(
				(call) => call.itemId === "restaurants" && call.role === "research",
			);

		it.each([
			["判通過", { ...passing("restaurants"), questionsForOwner: [question] }],
			[
				"判不通過",
				{
					...passing("restaurants"),
					pass: false,
					questionsForOwner: [question],
				},
			],
		] satisfies [string, ReviewVerdict][])(
			"審核員%s、需求都符合也沒有修正意見，只附上問題時，不再重查，直接卡住並保留問題",
			async (_case, onlyQuestions) => {
				const { run, calls } = runtime({
					review: { restaurants: [onlyQuestions] },
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(result.status).toBe("needs-owner-input");
				expect(item(result, "restaurants")).toMatchObject({
					status: "stuck",
					rounds: 1,
					questions: [question],
					stopReason: "owner-questions-only",
					problems: ["只剩要問擁有者的問題，重查無法解決"],
					lastAttempt: { research, verdict: { questionsForOwner: [question] } },
				});
				expect(researchCalls(calls)).toHaveLength(1);
			},
		);

		it("還有修正意見時，即使也附上問題，仍照常重查", async () => {
			const { run, calls } = runtime({
				review: {
					restaurants: [
						failing("restaurants", { questionsForOwner: [question] }),
					],
				},
			});

			await run({ limits: { maxRounds: 2 } });

			expect(researchCalls(calls)).toHaveLength(2);
		});
	});

	describe("上限輸入", () => {
		it("明確傳入 undefined 的欄位沿用預設值", async () => {
			const { run, calls } = runtime({
				review: {
					restaurants: improving("restaurants", defaultLimits.maxRounds),
				},
			});

			const result = await run({
				limits: { maxRounds: undefined, maxAgents: undefined },
			});

			expect(item(result, "restaurants")).toMatchObject({
				status: "stuck",
				rounds: defaultLimits.maxRounds,
			});
			expect(
				calls.filter(
					(call) => call.itemId === "restaurants" && call.role === "research",
				),
			).toHaveLength(defaultLimits.maxRounds);
		});

		it("明確傳入 undefined 的 maxAgents 仍受預設上限約束", async () => {
			const { run, calls } = runtime({
				review: { restaurants: improving("restaurants", 100) },
			});

			const result = await run({
				limits: { maxRounds: 100, maxAgents: undefined },
			});

			expect(result.status).toBe("agent-limit-reached");
			expect(calls).toHaveLength(defaultLimits.maxAgents);
		});

		it.each([
			["maxRounds", 0],
			["maxRounds", -1],
			["maxRounds", 1.5],
			["maxRounds", Number.NaN],
			["maxAgents", 0],
			["maxAgents", -3],
			["maxAgents", 2.5],
			["maxAgents", Number.NaN],
		] as const)(
			"%s 為 %s 時丟出指出該欄位的錯誤，且不派出 agent",
			async (field, value) => {
				const { run, calls } = runtime();

				await expect(run({ limits: { [field]: value } })).rejects.toThrow(
					field,
				);
				expect(calls).toHaveLength(0);
			},
		);
	});

	it("有研究項目沒有任何適用需求時丟出列出該項目的錯誤，且不派出 agent", async () => {
		const { run, calls } = runtime();

		await expect(
			run({
				requirements: {
					...requirements,
					requirements: [
						{
							id: "kid-menu",
							text: "餐廳要有兒童餐",
							appliesTo: ["restaurants"],
						},
					],
				},
			}),
		).rejects.toThrow("attractions");
		expect(calls).toHaveLength(0);
	});

	describe("agent 總數上限", () => {
		it("預設上限達到時就停止並回報", async () => {
			const { run, calls } = runtime({
				review: { restaurants: improving("restaurants", 100) },
			});

			const result = await run({ limits: { maxRounds: 100 } });

			expect(result.status).toBe("agent-limit-reached");
			expect(result.agentsUsed).toBe(defaultLimits.maxAgents);
			expect(calls).toHaveLength(defaultLimits.maxAgents);
		});

		it("上限可由呼叫端調整", async () => {
			const { run, calls } = runtime({
				review: { restaurants: improving("restaurants", 100) },
			});

			const result = await run({ limits: { maxRounds: 100, maxAgents: 7 } });

			expect(result.status).toBe("agent-limit-reached");
			expect(calls).toHaveLength(7);
		});

		it("平行執行中撞到上限，回報為撞到上限，被中斷的項目不算卡住", async () => {
			const { run } = runtime({
				review: {
					attractions: [failing("attractions")],
					restaurants: [failing("restaurants")],
				},
			});

			const result = await run({ limits: { maxRounds: 3, maxAgents: 5 } });

			expect(result.status).toBe("agent-limit-reached");
			expect(result.agentsUsed).toBe(5);
			expect(Object.keys(result).sort()).toEqual([
				"agentsUsed",
				"items",
				"status",
				"stuck",
			]);
			expect(result.items.map((outcome) => outcome.status).sort()).toEqual([
				"interrupted",
				"interrupted",
			]);
			if (result.status === "agent-limit-reached") {
				expect(result.stuck).toEqual([]);
			}
			// 交錯派出：restaurants 第 2 輪研究是第 6 個 agent，保留第 1 輪的研究與審核
			expect(item(result, "restaurants")).toMatchObject({
				status: "interrupted",
				lastAttempt: { research, verdict: failing("restaurants") },
			});
		});

		it("撞到上限時，另一個項目因其他例外失敗，標為卡住而不是被中斷", async () => {
			const { run } = runtime({
				research: {
					attractions: [() => Promise.reject(new Error("連線中斷"))],
				},
				review: { restaurants: [failing("restaurants")] },
			});

			const result = await run({ limits: { maxRounds: 100, maxAgents: 3 } });

			expect(result.status).toBe("agent-limit-reached");
			expect(item(result, "attractions").status).toBe("stuck");
			expect(item(result, "restaurants").status).toBe("interrupted");
		});

		it("已有項目卡住、另一項目撞到上限時，回報為撞到上限，並彙整卡住項目的問題與失敗原因", async () => {
			const { run } = runtime({
				review: {
					attractions: [failing("attractions")],
					restaurants: [failing("restaurants")],
				},
			});

			// 兩項交錯派出，restaurants 的審核是第 4 個 agent，attractions 已用完 1 輪而卡住
			const result = await run({ limits: { maxRounds: 1, maxAgents: 3 } });

			expect(result.status).toBe("agent-limit-reached");
			expect(item(result, "attractions").status).toBe("stuck");
			expect(item(result, "restaurants").status).toBe("interrupted");
			if (result.status === "agent-limit-reached") {
				expect(result.stuck).toEqual([
					{
						itemId: "attractions",
						stopReason: "max-rounds",
						questions: [],
						problems: ["補上營業時間的來源"],
					},
				]);
			}
		});

		it("agent 因其他原因丟出例外時不誤報為撞到上限", async () => {
			const { run } = runtime({
				research: {
					restaurants: [() => Promise.reject(new Error("連線中斷"))],
				},
			});

			const result = await run();

			expect(result.status).toBe("needs-owner-input");
			expect(item(result, "restaurants").status).toBe("stuck");
		});
	});
});

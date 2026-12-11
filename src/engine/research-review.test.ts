import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { ResearchItem } from "./pack-items.js";
import {
	type AgentOptions,
	constraintKinds,
	defaultLimits,
	type ResearchReviewInput,
	ResearchSession,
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

const transitItem: ResearchItem = {
	id: "transit",
	title: "交通",
	researchBrief: "查景點之間的路線",
	rubric: "每段路線有來源",
	dependsOn: ["attractions"],
};

const packWithTransit: PackDefinition = {
	...pack,
	items: [...pack.items, transitItem],
};

const baseInput: ResearchReviewInput = {
	requirements,
	pack,
	now: "2027-01-20T09:00:00+08:00",
};

const applicable: Record<string, string[]> = {
	attractions: ["kid-nap"],
	restaurants: ["kid-nap", "kid-menu"],
	transit: ["kid-nap"],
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
 * 需求都已達成、只剩阻擋問題，而且審核員沒回報上一輪的問題修好沒，程式無法判斷進展而照常重查到輪數上限；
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
	const calls: {
		role: Exclude<RoleName, "integrate">;
		itemId: string;
		prompt: string;
	}[] = [];
	const agent = async (prompt: string, options: AgentOptions) => {
		const schema = JSON.stringify(options.schema);
		const role =
			schema === researchSchema
				? "research"
				: schema === verdictSchema
					? "review"
					: undefined;
		if (!role) throw new Error(`未預期的 schema：${options.label}`);
		const itemId = packWithTransit.items.find((item) =>
			options.label.includes(item.id),
		)?.id;
		if (!itemId) throw new Error(`label 沒有標出研究項目：${options.label}`);
		const nth = calls.filter(
			(call) => call.role === role && call.itemId === itemId,
		).length;
		calls.push({ role, itemId, prompt });
		const replies =
			script[role]?.[itemId] ??
			(role === "research" ? [research] : [passing(itemId)]);
		const reply = replies[Math.min(nth, replies.length - 1)];
		return typeof reply === "function" ? reply() : reply;
	};
	return { agent, calls };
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
	return { run, calls: fake.calls };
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
			expect(calls).toContainEqual(
				expect.objectContaining({ role: "research", itemId: id }),
			);
			expect(calls).toContainEqual(
				expect.objectContaining({ role: "review", itemId: id }),
			);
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
				"上一輪需求都已達成、只剩阻擋問題，審核員沒回報修好沒（無從比較進展）",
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
						restaurants: [
							failing("restaurants"),
							null,
							failing("restaurants", {
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: false },
								],
							}),
						],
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

		describe("審核員回報上一輪退回的問題修好沒", () => {
			it("沒達成的需求沒變，但審核員回報上一輪的問題修好了，照常重查（sandbox20）", async () => {
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants"),
							failing("restaurants", {
								fixes: ["補上地址"],
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: true },
								],
							}),
							failing("restaurants", {
								fixes: ["補上地址"],
								previousProblemsFixed: [{ problem: "補上地址", fixed: false }],
							}),
						],
					},
				});

				const result = await run({ limits: { maxRounds: 4 } });

				expect(researchRounds(calls)).toBe(3);
				expect(item(result, "restaurants")).toMatchObject({
					status: "stuck",
					rounds: 3,
					stopReason: "no-progress",
				});
			});

			it("沒達成的需求沒變，審核員回報上一輪的問題一條都沒修好，第 2 輪就停", async () => {
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants"),
							failing("restaurants", {
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: false },
								],
							}),
						],
					},
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(researchRounds(calls)).toBe(2);
				expect(item(result, "restaurants")).toMatchObject({
					rounds: 2,
					stopReason: "no-progress",
				});
			});

			it("回報的條數和上一輪退回的問題對不上時，不算有進展，照需求集合判斷", async () => {
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants"),
							failing("restaurants", {
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: true },
									{ problem: "多出來的", fixed: true },
								],
							}),
						],
					},
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(researchRounds(calls)).toBe(2);
				expect(item(result, "restaurants")).toMatchObject({
					stopReason: "no-progress",
				});
			});

			it("需求都已達成、只剩 fixes，審核員回報一條都沒修好、需求集合也沒變時提早停", async () => {
				const met = { checks: passing("restaurants").checks };
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants", met),
							failing("restaurants", {
								...met,
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: false },
								],
							}),
						],
					},
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(researchRounds(calls)).toBe(2);
				expect(item(result, "restaurants")).toMatchObject({
					rounds: 2,
					stopReason: "no-progress",
				});
			});

			it("審核員回報一條都沒修好，但出現新的沒達成需求（安排改了）時照常重查", async () => {
				const met = { checks: passing("restaurants").checks };
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants", met),
							failing("restaurants", {
								previousProblemsFixed: [
									{ problem: "補上營業時間的來源", fixed: false },
								],
							}),
							passing("restaurants"),
						],
					},
				});

				const result = await run({ limits: { maxRounds: 3 } });

				expect(researchRounds(calls)).toBe(3);
				expect(item(result, "restaurants")).toMatchObject({
					status: "passed",
					rounds: 3,
				});
			});

			it("第 1 輪審核提示詞不要求回報；重審提示詞要求每個上一輪退回的問題都回報修好沒", async () => {
				const { run, calls } = runtime({
					review: {
						restaurants: [
							failing("restaurants", {
								fixes: ["補上營業時間的來源", "補上地址"],
							}),
							passing("restaurants"),
						],
					},
				});

				await run();

				const reviews = calls
					.filter((c) => c.itemId === "restaurants" && c.role === "review")
					.map((c) => c.prompt);
				expect(reviews[0]).not.toContain("previousProblemsFixed");
				expect(reviews[1]).toContain("previousProblemsFixed");
				expect(reviews[1]).toContain("依上面「當時退回的問題」的順序");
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

	describe("需求的達成要靠官方沒公布的資訊", () => {
		it("審核員提示詞要求依需求的退路判斷、沒退路時依同類設施推論，推論錯了會推翻安排的仍問擁有者", async () => {
			const { run, calls } = runtime();

			await run();

			const prompt = calls.find((call) => call.role === "review")?.prompt;
			expect(prompt).toContain("需求本身寫了退路");
			expect(prompt).toContain("依同類設施的常見情況推論安排");
			expect(prompt).toContain("推論錯了會推翻安排");
			expect(prompt).toContain("逐段查出官方本來沒公布的細節");
		});

		it("研究員提示詞要求照需求的退路安排，不為查不到的細節放棄排程", async () => {
			const { run, calls } = runtime();

			await run();

			const prompt = calls.find((call) => call.role === "research")?.prompt;
			expect(prompt).toContain("寫明試過哪些來源");
			expect(prompt).toContain("放棄排程");
		});
	});

	it("審核員提示詞要求項目不涉及且未違反的需求判 met: true 並寫「本項目不涉及」", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "review")?.prompt;
		expect(prompt).toContain(
			"該條 check 判 met: true，evidence 寫「本項目不涉及」",
		);
	});

	it("審核員提示詞要求需求可有不同解讀時照字面與擁有者原意判斷、不選寬鬆解讀，真的分不清楚寫進 questionsForOwner", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "review")?.prompt;
		expect(prompt).toContain("照字面與擁有者的原意判斷，不選比較寬鬆的解讀");
		expect(prompt).toContain("真的分不清楚時寫進 questionsForOwner");
	});

	describe("聚焦重審（第 2 輪起）", () => {
		const round1Research: ResearchResult = {
			summary: "第一版研究摘要",
			entries: [],
		};
		const round2Research: ResearchResult = {
			summary: "第二版研究摘要",
			entries: [],
		};
		const round1Verdict = failing("restaurants", {
			fixes: ["兒童餐沒附官方來源"],
		});

		const forItem = (
			calls: ReturnType<typeof runtime>["calls"],
			role: string,
		) =>
			calls.filter(
				(call) => call.role === role && call.itemId === "restaurants",
			);

		it("第 1 輪照完整標準審，提示詞沒有最近一次審核的研究與當時退回的問題；研究提示詞沒有只修正的指示", async () => {
			const { run, calls } = runtime();

			await run();

			const review = forItem(calls, "review")[0]?.prompt ?? "";
			expect(review).not.toContain("最近一次審核的研究結果");
			expect(review).not.toContain("當時退回的問題");
			const research = forItem(calls, "research")[0]?.prompt ?? "";
			expect(research).not.toContain("只修正");
		});

		it("第 2 輪審核提示詞帶入最近一次審核的研究與當時退回的問題，fixes 只能放三種問題，換掉的內容照完整標準審，並明寫優先於一般規則", async () => {
			const { run, calls } = runtime({
				research: { restaurants: [round1Research, round2Research] },
				review: {
					restaurants: [round1Verdict, passing("restaurants")],
				},
			});

			await run();

			const reviews = forItem(calls, "review");
			const round2 = reviews[1]?.prompt ?? "";
			expect(round2).toContain(JSON.stringify(round1Research));
			expect(round2).toContain(JSON.stringify(round2Research));
			expect(round2).toContain("兒童餐沒附官方來源");
			expect(round2).toContain("fixes 只能放三種問題");
			expect(round2).toContain("(c) 沒改動、但違反需求（met: false）的內容");
			expect(round2).toContain("與上面的規定衝突時以此為準");
			expect(round2).toContain("換掉或新增的景點、路線算改動，照完整標準審");
			expect(round2).toContain("一律寫進 suggestions，不寫進 fixes");
			expect(reviews[0]?.prompt).not.toContain("fixes 只能放三種問題");
		});

		it("優先規則放在審核提示詞最後，讀者最後讀到的是它", async () => {
			const { run, calls } = runtime({
				review: { restaurants: [round1Verdict, passing("restaurants")] },
			});

			await run();

			const round2 = forItem(calls, "review")[1]?.prompt ?? "";
			expect(round2.lastIndexOf("重審的優先規則")).toBeGreaterThan(
				round2.lastIndexOf("官方明明查得到卻沒查"),
			);
		});

		it("接續時第 1 輪即使帶著退回的問題，審核與研究都不套用聚焦重審", async () => {
			const fake = fakeAgent({});
			const session = new ResearchSession(
				{ agent: fake.agent, parallel, log: () => {} },
				baseInput,
				defaultLimits,
			);
			const target = session
				.allItems()
				.find((entry) => entry.item.id === "restaurants");
			if (!target) throw new Error("沒有 restaurants");

			await session.research([
				{ ...target, problems: ["統整退回的問題"], prior: round1Research },
			]);

			const review = forItem(fake.calls, "review")[0]?.prompt ?? "";
			expect(review).not.toContain("當時退回的問題");
			expect(review).not.toContain("fixes 只能放三種問題");
			const first = forItem(fake.calls, "research")[0]?.prompt ?? "";
			expect(first).toContain("統整退回的問題");
			expect(first).not.toContain("只修正");
		});

		it("接續時第 1 輪研究員格式不合格，下一輪仍帶著統整退回的問題", async () => {
			const fake = fakeAgent({
				research: { restaurants: [{ oops: true }, research] },
				review: { restaurants: [passing("restaurants")] },
			});
			const session = new ResearchSession(
				{ agent: fake.agent, parallel, log: () => {} },
				baseInput,
				defaultLimits,
			);
			const target = session
				.allItems()
				.find((entry) => entry.item.id === "restaurants");
			if (!target) throw new Error("沒有 restaurants");

			await session.research([
				{ ...target, problems: ["統整退回的問題"], prior: round1Research },
			]);

			const second = forItem(fake.calls, "research")[1]?.prompt ?? "";
			expect(second).toContain("研究員沒有回傳符合格式");
			expect(second).toContain("summary：");
			expect(second).toContain("統整退回的問題");
			expect(second).not.toContain("只修正");
		});

		it("第 2 輪研究提示詞要求只修正退回的問題、其他維持原樣，問題需要換景點或路線時才換", async () => {
			const { run, calls } = runtime({
				review: { restaurants: [round1Verdict, passing("restaurants")] },
			});

			await run();

			const researches = forItem(calls, "research");
			expect(researches[1]?.prompt).toContain("只修正");
			expect(researches[1]?.prompt).toContain("其他段落維持原樣");
			expect(researches[1]?.prompt).toContain("需要換景點或換路線");
		});

		it("上一輪審核格式不合格時，第 3 輪拿最近一次合格的審核結果與對應的研究結果比對", async () => {
			const { run, calls } = runtime({
				research: {
					restaurants: [round1Research, round2Research, research],
				},
				review: {
					restaurants: [round1Verdict, { oops: true }, passing("restaurants")],
				},
			});

			await run();

			const reviews = forItem(calls, "review");
			const round2 = reviews[1]?.prompt ?? "";
			expect(round2).toContain("當時退回的問題");
			const round3 = reviews[2]?.prompt ?? "";
			expect(round3).toContain("兒童餐沒附官方來源");
			expect(round3).toContain(JSON.stringify(round1Research));
			expect(round3).not.toContain(JSON.stringify(round2Research));
			const researches = forItem(calls, "research");
			expect(researches[1]?.prompt).toContain("只修正");
			// 有比對基準，下一輪的審核仍是聚焦重審，研究員也要只修正、不整份重寫
			expect(researches[2]?.prompt).toContain("只修正");
			expect(researches[2]?.prompt).toContain("審核員沒有回傳符合格式");
			expect(researches[2]?.prompt).toContain("兒童餐沒附官方來源");
		});

		it("研究員格式不合格的下一輪，研究提示詞仍有只修正的指示與當時退回的問題，審核也照最近一次合格的比對", async () => {
			const { run, calls } = runtime({
				research: {
					restaurants: [round1Research, { oops: true }, round2Research],
				},
				review: {
					restaurants: [round1Verdict, passing("restaurants")],
				},
			});

			await run();

			const researches = forItem(calls, "research");
			expect(researches[2]?.prompt).toContain("只修正");
			expect(researches[2]?.prompt).toContain("研究員沒有回傳符合格式");
			// 第 3 輪的審核會檢查當時退回的問題，研究員也要看得到
			expect(researches[2]?.prompt).toContain("兒童餐沒附官方來源");
			const round3Review = forItem(calls, "review")[1]?.prompt ?? "";
			expect(round3Review).toContain(JSON.stringify(round1Research));
			expect(round3Review).toContain("兒童餐沒附官方來源");
		});

		it("沒有合格審核結果可比對時，照完整標準審", async () => {
			const { run, calls } = runtime({
				review: { restaurants: [{ oops: true }, passing("restaurants")] },
			});

			await run();

			const reviews = forItem(calls, "review");
			expect(reviews[1]?.prompt).not.toContain("當時退回的問題");
			const researches = forItem(calls, "research");
			expect(researches[1]?.prompt).not.toContain("只修正");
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

	describe("退回重查的原因與限制條件（#94）", () => {
		const reason =
			"午餐請改在東京玩具美術館到四谷三丁目之間，要接上 13:00 午睡";
		const prior: ResearchResult = { summary: "上一版研究摘要", entries: [] };
		const forItem = (
			calls: ReturnType<typeof runtime>["calls"],
			role: string,
		) =>
			calls.filter(
				(call) => call.role === role && call.itemId === "restaurants",
			);
		const rerun = async (script: Script) => {
			const fake = fakeAgent(script);
			const session = new ResearchSession(
				{ agent: fake.agent, parallel, log: () => {} },
				baseInput,
				defaultLimits,
			);
			const target = session
				.allItems()
				.find((entry) => entry.item.id === "restaurants");
			if (!target) throw new Error("沒有 restaurants");
			await session.research([{ ...target, problems: [reason], prior }]);
			return fake.calls;
		};
		const twoRounds: Script = {
			review: {
				restaurants: [
					failing("restaurants", { fixes: ["兒童餐沒附官方來源"] }),
					passing("restaurants"),
				],
			},
		};
		const count = (text: string, part: string) => text.split(part).length - 1;

		it("研究提示詞每一輪都帶重查原因與限制條件的規定，第 1 輪不重複列同一條原因", async () => {
			const calls = await rerun(twoRounds);

			const prompts = forItem(calls, "research").map((call) => call.prompt);
			expect(prompts).toHaveLength(2);
			for (const prompt of prompts) {
				expect(prompt).toContain("這次重查的原因");
				expect(prompt).toContain(reason);
				expect(prompt).toContain("不能違反");
				expect(prompt).toContain("不要越界另找");
			}
			expect(count(prompts[0] ?? "", reason)).toBe(1);
			expect(prompts[1]).toContain("兒童餐沒附官方來源");
		});

		it("審核提示詞每一輪（含沒有比對基準的第 1 輪）都帶重查原因，並規定越界判 fixes、限制內找不到寫進 questionsForOwner", async () => {
			const calls = await rerun(twoRounds);

			const prompts = forItem(calls, "review").map((call) => call.prompt);
			expect(prompts).toHaveLength(2);
			for (const prompt of prompts) {
				expect(prompt).toContain("這次重查的原因");
				expect(prompt).toContain(reason);
				expect(prompt).toContain(constraintKinds);
				expect(prompt).toContain("越界的結果寫進 fixes");
				expect(prompt).toContain("改寫進 questionsForOwner 讓擁有者決定");
			}
		});

		it("審核提示詞說明 questionsForOwner 只適用於寫明限制條件的原因，且不取代官方查得到卻沒查的 fixes；沒寫限制的原因（例如依賴項目重查）照樣顯示", async () => {
			const dependencyReason = "依賴的項目「景點」重新研究了，請對照最新結果";
			const fake = fakeAgent({});
			const session = new ResearchSession(
				{ agent: fake.agent, parallel, log: () => {} },
				baseInput,
				defaultLimits,
			);
			const target = session
				.allItems()
				.find((entry) => entry.item.id === "restaurants");
			if (!target) throw new Error("沒有 restaurants");
			await session.research([
				{ ...target, problems: [dependencyReason], prior },
			]);

			const prompt = forItem(fake.calls, "review")[0]?.prompt ?? "";
			expect(prompt).toContain(dependencyReason);
			expect(prompt).toContain("不是每條原因都寫了限制條件");
			expect(prompt).toContain(
				"只有在原因明確寫明限制條件、研究員照實寫明試過什麼、而且試過的做法合理時",
			);
			expect(prompt).toContain("不能取代「官方明明查得到卻沒查」的 fixes");
		});

		it("第 2 輪聚焦重審有重查原因時，fixes 多第四種：違反限制條件；沒有重查原因時維持三種", async () => {
			const calls = await rerun(twoRounds);
			const second = forItem(calls, "review")[1]?.prompt ?? "";
			expect(second).toContain("fixes 只能放四種問題");
			expect(second).toContain(
				`(d) 違反重查原因寫明的限制條件（${constraintKinds}）的內容`,
			);

			const fresh = runtime({
				review: {
					restaurants: [
						failing("restaurants", { fixes: ["補來源"] }),
						passing("restaurants"),
					],
				},
			});
			await fresh.run();
			const freshSecond = forItem(fresh.calls, "review")[1]?.prompt ?? "";
			expect(freshSecond).toContain("fixes 只能放三種問題");
			expect(freshSecond).not.toContain("(d)");
		});

		it("第一次研究（沒有上一版）不帶重查原因", async () => {
			const { run, calls } = runtime();

			await run();

			for (const call of calls) {
				expect(call.prompt).not.toContain("這次重查的原因");
			}
		});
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
				[expect.stringContaining("研究員沒有回傳符合格式的研究結果，")],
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
			"最後一輪%s時，仍保留之前各輪的 questionsForOwner，失敗原因是最後一輪的格式錯誤加上還沒修好的退回問題",
			async (_case, script, expectedProblem) => {
				const { run } = runtime(script);

				const result = await run({ limits: { maxRounds: 4 } });

				expect(stuckOf(result)).toEqual([
					{
						itemId: "restaurants",
						stopReason: "max-rounds",
						questions: ["較早的問題", "最近的問題"],
						problems: [
							expect.stringContaining(expectedProblem),
							...(third?.fixes ?? []),
						],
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

describe("項目依賴", () => {
	const attractionsResearch: ResearchResult = {
		summary: "淺草寺與上野公園",
		entries: [],
	};
	const withTransit = { pack: packWithTransit };
	const script: Script = { research: { attractions: [attractionsResearch] } };

	it("依賴項目通過審核後才派被依賴的項目，其他項目照舊平行", async () => {
		const { run, calls } = runtime(script);

		const result = await run(withTransit);

		expect(result.status).toBe("all-passed");
		const firstOf = (role: string, itemId: string) =>
			calls.findIndex((c) => c.role === role && c.itemId === itemId);
		expect(firstOf("research", "transit")).toBeGreaterThan(
			firstOf("review", "attractions"),
		);
		expect(firstOf("research", "restaurants")).toBeLessThan(
			firstOf("review", "attractions"),
		);
		expect(item(result, "transit")).toMatchObject({
			status: "passed",
			rounds: 1,
		});
		expect(result.items.map((outcome) => outcome.itemId)).toEqual([
			"attractions",
			"restaurants",
			"transit",
		]);
	});

	it("研究與審核提示詞都帶著依賴項目通過的研究結果，依賴項目自己的提示詞沒有", async () => {
		const { run, calls } = runtime(script);

		await run(withTransit);

		for (const role of ["research", "review"]) {
			const prompt = calls.find(
				(c) => c.role === role && c.itemId === "transit",
			)?.prompt;
			expect(prompt).toContain("淺草寺與上野公園");
			expect(prompt).toContain("依賴項目「景點」");
		}
		const attractionsPrompts = calls
			.filter((c) => c.itemId === "attractions" && c.role === "research")
			.map((c) => c.prompt);
		expect(attractionsPrompts.join("")).not.toContain("依賴項目");
	});

	it("依賴項目沒通過時，被依賴的項目不派 agent，標為依賴沒通過", async () => {
		const { run, calls } = runtime({
			...script,
			review: { attractions: [failing("attractions")] },
		});

		const result = await run(withTransit);

		expect(result.status).toBe("needs-owner-input");
		expect(calls.filter((c) => c.itemId === "transit")).toEqual([]);
		expect(result.agentsUsed).toBe(calls.length);
		expect(item(result, "transit")).toMatchObject({
			status: "stuck",
			stopReason: "dependency-not-passed",
			rounds: 0,
			questions: [],
		});
		if (result.status === "needs-owner-input") {
			const blocked = result.stuck.find((s) => s.itemId === "transit");
			expect(blocked?.problems.join("")).toContain("景點");
		}
	});

	it("依賴項目撞到 agent 上限時，被依賴的項目也標為中斷而不派 agent", async () => {
		const { run, calls } = runtime({
			review: { attractions: [failing("attractions")] },
		});

		const result = await run({
			...withTransit,
			limits: { maxRounds: 3, maxAgents: 3 },
		});

		expect(result.status).toBe("agent-limit-reached");
		expect(calls.filter((c) => c.itemId === "transit")).toEqual([]);
		expect(item(result, "transit").status).toBe("interrupted");
	});

	it("連鎖依賴逐層等待，上游沒通過時整串都不派 agent", async () => {
		const chain: PackDefinition = {
			...packWithTransit,
			items: [
				...packWithTransit.items,
				{
					...transitItem,
					id: "tickets",
					title: "票券",
					dependsOn: ["transit"],
				},
			],
		};
		const { run, calls } = runtime({
			review: { attractions: [failing("attractions")] },
		});

		const result = await run({ pack: chain });

		expect(
			calls.filter((c) => ["transit", "tickets"].includes(c.itemId)),
		).toEqual([]);
		expect(item(result, "tickets")).toMatchObject({
			status: "stuck",
			stopReason: "dependency-not-passed",
		});
	});
});

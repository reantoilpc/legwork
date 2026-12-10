import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { Itinerary } from "../contracts/itinerary.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import { type PlanInput, type PlanResult, runPlan } from "./plan.js";
import {
	type AgentOptions,
	constraintKinds,
	type PassedItem,
	type WorkflowRuntime,
} from "./research-review.js";
import { type RoleName, roles } from "./roles.js";
import type { IssueCounts, ItemStats } from "./stats.js";

const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "小孩每天 13:00 午睡", appliesTo: ["*"] },
		{ id: "kid-menu", text: "餐廳要有兒童餐", appliesTo: ["restaurants"] },
		{ id: "stroller", text: "景點要能推嬰兒車", appliesTo: ["attractions"] },
	],
	budget: { amount: 60000, currency: "TWD", covers: "整趟" },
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
		{
			id: "lodging",
			title: "住宿",
			researchBrief: "找住宿",
			rubric: "離車站近",
		},
	],
	integratorRubric: "不衝突",
	outputFormat: "itinerary",
};

const packWithTransit: PackDefinition = {
	...pack,
	items: [
		...pack.items,
		{
			id: "transit",
			title: "交通",
			researchBrief: "查景點之間的路線",
			rubric: "每段路線有來源",
			dependsOn: ["attractions"],
		},
	],
};

const baseInput: PlanInput = {
	requirements,
	pack,
	now: "2027-01-20T09:00:00+08:00",
};

const applicable: Record<string, string[]> = {
	attractions: ["kid-nap", "stroller"],
	restaurants: ["kid-nap", "kid-menu"],
	lodging: ["kid-nap"],
	transit: ["kid-nap"],
};

const allRequirementIds = requirements.requirements.map((r) => r.id);

const itinerary: Itinerary = {
	formatVersion: 0,
	generatedAt: "2027-01-20T09:30:00+08:00",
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
			rateDate: "2027-01-20",
		},
		high: {
			local: { amount: 200000, currency: "JPY" },
			home: { amount: 40000, currency: "TWD" },
			rateDate: "2027-01-20",
		},
		includes: ["門票", "交通", "餐費"],
		basis: "逐筆金額加總，餐費每餐 1,200 日圓估算",
	},
};

function integration(
	extra: Partial<IntegrationResult> = {},
): IntegrationResult {
	return {
		itinerary,
		coveredRequirementIds: allRequirementIds,
		gaps: [],
		assumptionSources: [],
		...extra,
	};
}

function researchFor(itemId: string, version = 1): ResearchResult {
	return { summary: `${itemId} 研究第 ${version} 版`, entries: [] };
}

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

function failing(itemId: string): ReviewVerdict {
	return {
		pass: false,
		checks: (applicable[itemId] ?? []).map((requirementId) => ({
			requirementId,
			met: false,
			evidence: "沒有提到",
		})),
		fixes: ["補上營業時間的來源"],
		questionsForOwner: ["可以接受步行 20 分鐘嗎"],
		assumptions: [],
		unobtainable: [],
		suggestions: [],
	};
}

type Reply = unknown | (() => Promise<unknown>);

/** 研究與審核依項目、統整依次數，依序回傳預先寫好的結果；用完就重複最後一個。 */
interface Script {
	research?: Record<string, Reply[]>;
	review?: Record<string, Reply[]>;
	integrate?: Reply[];
}

const schemaRoles: [string, RoleName][] = [
	[JSON.stringify(toWorkflowSchema("research")), "research"],
	[JSON.stringify(toWorkflowSchema("verdict")), "review"],
	[JSON.stringify(toWorkflowSchema("integration")), "integrate"],
];

interface Call {
	role: RoleName;
	itemId?: string;
	prompt: string;
}

function fakeAgent(script: Script) {
	const calls: Call[] = [];
	const dispatched: { role: RoleName; options: AgentOptions }[] = [];
	const agent = async (prompt: string, options: AgentOptions) => {
		const schema = JSON.stringify(options.schema);
		const role = schemaRoles.find(([known]) => known === schema)?.[1];
		if (!role) throw new Error(`未預期的 schema：${options.label}`);
		dispatched.push({ role, options });
		if (role === "integrate") {
			const nth = calls.filter((call) => call.role === role).length;
			calls.push({ role, prompt });
			const replies = script.integrate ?? [integration()];
			return reply(replies[Math.min(nth, replies.length - 1)]);
		}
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
			(role === "research"
				? [researchFor(itemId, 1), researchFor(itemId, 2)]
				: [passing(itemId)]);
		return reply(replies[Math.min(nth, replies.length - 1)]);
	};
	return { agent, calls, dispatched };
}

function reply(value: Reply): unknown {
	return typeof value === "function" ? value() : value;
}

// 與 Workflow 相同：thunk 丟出的例外被吞成 null
const parallel: WorkflowRuntime["parallel"] = (thunks) =>
	Promise.all(thunks.map((thunk) => thunk().catch(() => null)));

function runtime(script: Script = {}) {
	const fake = fakeAgent(script);
	const run = (input: Partial<PlanInput> = {}) =>
		runPlan(
			{ agent: fake.agent, parallel, log: () => {} },
			{ ...baseInput, ...input },
		);
	return { run, calls: fake.calls, dispatched: fake.dispatched };
}

function count(calls: Call[], role: RoleName, itemId?: string): number {
	return calls.filter(
		(call) =>
			call.role === role && (itemId === undefined || call.itemId === itemId),
	).length;
}

function expectStatus<S extends PlanResult["status"]>(
	result: PlanResult,
	status: S,
): Extract<PlanResult, { status: S }> {
	expect(result.status).toBe(status);
	if (result.status !== status) throw new Error(`狀態是 ${result.status}`);
	return result as Extract<PlanResult, { status: S }>;
}

/** 預設為這次第 1 輪就通過、派出研究員與審核員各一個的項目。 */
function itemStats(
	itemId: string,
	overrides: Partial<ItemStats> = {},
): ItemStats {
	return {
		itemId,
		status: "passed",
		reused: false,
		totalRounds: 1,
		passedFirstRound: true,
		agents: 2,
		wastedAgents: 0,
		issues: noIssues,
		stopReason: null,
		...overrides,
	};
}

const noIssues: IssueCounts = {
	unmetRequirements: 0,
	fixes: 0,
	questionsForOwner: 0,
	unobtainable: 0,
	suggestions: 0,
	assumptions: 0,
};

/** failing() 的審核結果：需求都標未達成、一條修正意見、一個要問擁有者的問題。 */
function failingIssues(itemId: string): IssueCounts {
	return {
		...noIssues,
		unmetRequirements: (applicable[itemId] ?? []).length,
		fixes: 1,
		questionsForOwner: 1,
	};
}

/** 各項目與統整的 agent 數加起來要等於總數，也等於實際派出的次數，沒有漏記或重複記。 */
function expectBalanced(result: PlanResult, calls: Call[]) {
	const { stats } = result;
	expect(
		stats.items.reduce((total, item) => total + item.agents, 0) +
			count(calls, "integrate"),
	).toBe(stats.agents);
	expect(stats.agents).toBe(calls.length);
}

describe("依角色派 agent", () => {
	it("研究、審核、統整派出時帶的是角色設定中的 agentType 與 effort", async () => {
		const { run, dispatched } = runtime();

		await run();

		expect(new Set(dispatched.map((entry) => entry.role))).toEqual(
			new Set(["research", "review", "integrate"]),
		);
		for (const { role, options } of dispatched) {
			expect(options.agentType).toBe(roles[role].agentType);
			expect(options.effort).toBe(roles[role].effort);
		}
	});

	it("統整退回重查時，重派的研究員與審核員也帶角色設定中的 agentType 與 effort", async () => {
		const { run, calls, dispatched } = runtime({
			integrate: [
				integration({ coveredRequirementIds: ["kid-nap", "stroller"] }),
				integration(),
			],
		});

		await run();

		expect(count(calls, "research", "restaurants")).toBe(2);
		const firstIntegrate = dispatched.findIndex(
			(entry) => entry.role === "integrate",
		);
		const reworked = dispatched
			.slice(firstIntegrate + 1)
			.filter((entry) => entry.role !== "integrate");
		expect(reworked.map((entry) => entry.role).sort()).toEqual([
			"research",
			"review",
		]);
		for (const { role, options } of reworked) {
			expect(options.agentType).toBe(roles[role].agentType);
			expect(options.effort).toBe(roles[role].effort);
		}
	});
});

describe("統整", () => {
	it("全部項目通過後統整一次，涵蓋所有需求且沒有缺漏時回傳行程", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(await run(), "ready");

		expect(result.itinerary).toEqual(itinerary);
		expect(result.items.map((item) => item.itemId)).toEqual([
			"attractions",
			"restaurants",
			"lodging",
		]);
		expect(count(calls, "integrate")).toBe(1);
		expect(result.stats.agents).toBe(7);
	});

	it("統整員提示詞要求需求可有不同解讀時照較嚴格的解讀安排並在 provenance note 註明，嚴格解讀做不到才寫進 gaps", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain(
			"照比較嚴格、對擁有者比較保守的解讀安排（例如雨天備案就每天另排）",
		);
		expect(prompt).toContain("provenance note 註明採用的解讀");
		expect(prompt).toContain("嚴格解讀做不到才寫進 gaps");
	});

	it("統整員看得到各研究項目的審核標準，標準已接受或列為寫進建議的做法不寫進 gaps（sandbox16 統整員退回交通標準明文接受的估算）", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("[restaurants] 可帶小孩");
		expect(prompt).toContain("[lodging] 離車站近");
		expect(prompt).toContain(
			"研究項目的審核標準已接受、或列為寫進建議不退回的做法，不要寫進 gaps；這些做法只有在違反需求、統整標準或造成跨項目衝突時才寫",
		);
		expect(prompt).toContain("研究項目審核標準接受且不違反需求文字的替代做法");
	});
});

function assuming(itemId: string, assumptions: string[]): ReviewVerdict {
	return { ...passing(itemId), assumptions };
}

const hotelArea = { id: "hotel-area", text: "飯店在東京站附近" };
const hotelAreaAssumption = { ...hotelArea, unobtainable: false };

/** 行程中有一段依賴 hotel-area 假設。 */
const itineraryWithHotelArea: Itinerary = {
	...itinerary,
	days: [
		{
			date: "2027-03-28",
			timeline: [
				{
					id: "d1-hotel",
					start: "12:30",
					kind: "lodging",
					title: "回飯店午睡",
					provenance: {
						status: "unconfirmed",
						sources: [],
						note: "飯店位置未定",
						assumptionIds: ["hotel-area"],
					},
				},
			],
		},
	],
	assumptions: [hotelArea],
};

describe("假設", () => {
	const reviews = {
		attractions: [assuming("attractions", ["當天不下雨"])],
		restaurants: [assuming("restaurants", ["飯店在東京車站一帶"])],
		lodging: [assuming("lodging", ["住在東京站附近"])],
	};

	it("統整員合併同義假設時，規劃結果列出合併後的假設與它影響的項目，未歸屬的審核假設單獨列出", async () => {
		const { run, calls } = runtime({
			review: reviews,
			integrate: [
				integration({
					itinerary: itineraryWithHotelArea,
					assumptionSources: [
						{
							assumptionId: "hotel-area",
							from: ["lodging-a1", "restaurants-a1"],
						},
					],
				}),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.assumptions).toEqual([
			{
				id: "hotel-area",
				text: "飯店在東京站附近",
				unobtainable: false,
				affects: ["restaurants", "lodging"],
			},
			{
				id: "attractions-a1",
				text: "當天不下雨",
				unobtainable: false,
				affects: ["attractions"],
			},
		]);
		// 沒被合併的審核假設由程式補進行程資料
		expect(result.itinerary.assumptions).toEqual([
			hotelArea,
			{ id: "attractions-a1", text: "當天不下雨" },
		]);
		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("[restaurants-a1] 飯店在東京車站一帶");
		expect(prompt).toContain("[attractions-a1] 當天不下雨");
	});

	it("統整員提示詞要求：需求只差官方沒公布的資訊時，依 provenance 的 unconfirmed 與 note 標待確認，不自己新增沒有來源的行程假設，assumptionIds 只填合併後的行程假設 id", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("需求只差官方沒公布的資訊");
		expect(prompt).toContain("不要自己新增沒有來源的 itinerary.assumptions");
		expect(prompt).toContain(
			"assumptionIds 填合併後的 itinerary.assumptions id",
		);
		expect(prompt).toContain("行程明確違反需求時，仍要寫進 gaps");
	});

	it("有審核假設時，統整員提示詞要求：依賴假設的資訊不論在哪裡都填 assumptionIds、標 unconfirmed 並在 note 說明，不可標 inferred；標 inferred 的資訊不填 assumptionIds", async () => {
		const { run, calls } = runtime({ review: reviews });

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain(
			"依賴假設的資訊（每天行程、practicalInfo 的預算或其他地方都一樣）在 provenance 填 assumptionIds、status 標 unconfirmed，note 說明待確認什麼，不可標 inferred；標 inferred 的資訊不填 assumptionIds",
		);
	});

	it("沒有審核假設時，統整員提示詞不出現 assumptionIds 的標記規則", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).not.toContain("標 inferred 的資訊不填 assumptionIds");
	});

	it("沒有任何假設時，規劃結果的假設為空", async () => {
		const { run } = runtime();

		const result = expectStatus(await run(), "ready");

		expect(result.assumptions).toEqual([]);
	});

	it.each<[string, Partial<IntegrationResult>, string]>([
		[
			"來源引用不存在的審核假設",
			{
				itinerary: itineraryWithHotelArea,
				assumptionSources: [
					{ assumptionId: "hotel-area", from: ["lodging-a9"] },
				],
			},
			"lodging-a9",
		],
		[
			"來源引用不存在的行程假設",
			{
				assumptionSources: [
					{ assumptionId: "hotel-area", from: ["lodging-a1"] },
				],
			},
			"hotel-area",
		],
		[
			"行程假設沒有列出來源",
			{ itinerary: itineraryWithHotelArea, assumptionSources: [] },
			"hotel-area",
		],
		[
			"行程假設的來源為空",
			{
				itinerary: itineraryWithHotelArea,
				assumptionSources: [{ assumptionId: "hotel-area", from: [] }],
			},
			"hotel-area",
		],
		[
			"行程假設 id 與未歸屬的審核假設編號相同",
			{
				itinerary: {
					...itinerary,
					assumptions: [{ id: "attractions-a1", text: "飯店在東京站附近" }],
				},
				assumptionSources: [
					{
						assumptionId: "attractions-a1",
						from: ["lodging-a1", "restaurants-a1"],
					},
				],
			},
			"attractions-a1",
		],
	])(
		"%s時視為統整問題，帶著問題進入下一次統整，不重查",
		async (_case, broken, mentioned) => {
			const { run, calls } = runtime({
				review: reviews,
				integrate: [
					integration(broken),
					integration({
						itinerary: itineraryWithHotelArea,
						assumptionSources: [
							{
								assumptionId: "hotel-area",
								from: ["lodging-a1", "restaurants-a1"],
							},
						],
					}),
				],
			});

			expectStatus(await run(), "ready");

			expect(count(calls, "integrate")).toBe(2);
			expect(count(calls, "research")).toBe(3);
			const second = calls.filter((call) => call.role === "integrate")[1];
			expect(second?.prompt).toContain(`（*）`);
			expect(second?.prompt).toContain(mentioned);
		},
	);
});

describe("擁有者修正假設", () => {
	function previousItem(itemId: string, assumptions: string[]): PassedItem {
		return {
			itemId,
			status: "passed",
			rounds: 1,
			researchedAt: "2027-01-10T09:00:00+08:00",
			research: { summary: `${itemId} 上次的研究`, entries: [] },
			verdict: assuming(itemId, assumptions),
			assumptions: assumptions.map((text, index) => ({
				id: `${itemId}-a${index + 1}`,
				text,
				unobtainable: false,
			})),
			suggestions: [],
		};
	}

	const previous = {
		items: [
			previousItem("attractions", ["當天不下雨"]),
			previousItem("restaurants", ["飯店在東京車站一帶"]),
			previousItem("lodging", ["住在東京站附近"]),
		],
		assumptions: [
			{ ...hotelAreaAssumption, affects: ["restaurants", "lodging"] },
			{
				id: "attractions-a1",
				text: "當天不下雨",
				unobtainable: false,
				affects: ["attractions"],
			},
		],
	};

	const correctHotelArea: NonNullable<PlanInput["revise"]> = {
		previous,
		corrections: [{ assumptionId: "hotel-area", correction: "飯店在新宿" }],
	};

	/** 重跑的審核員也要逐條確認更正需求，否則項目不會通過。 */
	function checksCorrection(itemId: string, id = "owner-correction-1") {
		const verdict = passing(itemId);
		return {
			...verdict,
			checks: [
				...verdict.checks,
				{ requirementId: id, met: true, evidence: "已改以新宿安排" },
			],
		};
	}

	const reviewsCorrection = {
		restaurants: [checksCorrection("restaurants")],
		lodging: [checksCorrection("lodging")],
	};

	const coversCorrection = integration({
		coveredRequirementIds: [...allRequirementIds, "owner-correction-1"],
	});

	it("只重跑受影響的項目，其餘沿用上次結果，再帶著更正需求重新統整", async () => {
		const { run, calls } = runtime({
			review: reviewsCorrection,
			integrate: [coversCorrection],
		});

		const result = expectStatus(
			await run({ revise: correctHotelArea }),
			"ready",
		);

		expect(count(calls, "research", "attractions")).toBe(0);
		expect(count(calls, "review", "attractions")).toBe(0);
		expect(count(calls, "research", "restaurants")).toBe(1);
		expect(count(calls, "research", "lodging")).toBe(1);
		expect(count(calls, "integrate")).toBe(1);
		expect(result.stats.agents).toBe(5);
		expect(result.items.map((item) => item.itemId)).toEqual([
			"attractions",
			"restaurants",
			"lodging",
		]);
		expect(result.items[0]).toEqual(previous.items[0]);
		expect(result.items[1]?.research).toEqual(researchFor("restaurants", 1));
		expect(result.items.map((item) => item.researchedAt)).toEqual([
			"2027-01-10T09:00:00+08:00",
			baseInput.now,
			baseInput.now,
		]);
	});

	it("結果的 requirements 含更正需求，存檔後 resume 才有這次實際用的需求清單", async () => {
		const { run } = runtime({
			review: reviewsCorrection,
			integrate: [coversCorrection],
		});

		const result = await run({ revise: correctHotelArea });

		expect(result.requirements.requirements.map((r) => r.id)).toEqual([
			...allRequirementIds,
			"owner-correction-1",
		]);
		expect(result.requirements.budget).toEqual(requirements.budget);
	});

	it("統計中沿用上次結果的項目標為沿用，這次的 agent 與輪數都是 0", async () => {
		const { run } = runtime({
			review: reviewsCorrection,
			integrate: [coversCorrection],
		});

		const result = expectStatus(
			await run({ revise: correctHotelArea }),
			"ready",
		);

		expect(result.stats).toMatchObject({
			agents: 5,
			wastedAgents: 0,
			integrations: 1,
			items: [
				itemStats("attractions", {
					reused: true,
					totalRounds: 0,
					passedFirstRound: false,
					agents: 0,
					// 沿用上次的審核結果，那份審核有一條假設
					issues: { ...noIssues, assumptions: 1 },
				}),
				itemStats("restaurants"),
				itemStats("lodging"),
			],
		});
	});

	it("沿用的項目被統整退回重查後，統計改計這次的研究，不再標為沿用", async () => {
		const { run, calls } = runtime({
			review: reviewsCorrection,
			integrate: [
				integration({
					coveredRequirementIds: [...allRequirementIds, "owner-correction-1"],
					gaps: [{ itemId: "attractions", problem: "雨天備案不足" }],
				}),
				coversCorrection,
			],
		});

		const result = expectStatus(
			await run({ revise: correctHotelArea }),
			"ready",
		);

		expect(result.stats.items[0]).toEqual(itemStats("attractions"));
		expect(result.stats).toMatchObject({
			agents: 8,
			wastedAgents: 1,
			integrations: 2,
		});
		expectBalanced(result, calls);
	});

	it("更正內容轉成擁有者已確認的需求，重跑的研究員、審核員與統整員都看得到", async () => {
		const { run, calls } = runtime({
			review: reviewsCorrection,
			integrate: [coversCorrection],
		});

		await run({ revise: correctHotelArea });

		const prompts = (role: RoleName, itemId?: string) =>
			calls
				.filter((call) => call.role === role && call.itemId === itemId)
				.map((call) => call.prompt);
		const requirementLine = "[owner-correction-1]";
		const [research] = prompts("research", "lodging");
		expect(research).toContain(requirementLine);
		expect(research).toContain("飯店在東京站附近");
		expect(research).toContain("飯店在新宿");
		expect(research).toContain("lodging 上次的研究");
		expect(prompts("review", "restaurants")[0]).toContain(requirementLine);
		expect(prompts("integrate")[0]).toContain("（適用：restaurants、lodging）");
		expect(prompts("integrate")[0]).toContain(requirementLine);
	});

	it("統整結果沒有涵蓋更正需求時，退回受影響的項目重查", async () => {
		const { run, calls } = runtime({
			review: reviewsCorrection,
			integrate: [integration(), coversCorrection],
		});

		expectStatus(await run({ revise: correctHotelArea }), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research", "lodging")).toBe(2);
		expect(count(calls, "research", "attractions")).toBe(0);
	});

	it("沿用的項目保留上次的補充建議，重新統整後行前待辦只出現一次", async () => {
		const tip = { id: "attractions-s1", text: "補上門票價格" };
		const [attractions, ...rest] = previous.items as [
			PassedItem,
			...PassedItem[],
		];
		const { run } = runtime({
			review: reviewsCorrection,
			integrate: [coversCorrection],
		});

		const result = expectStatus(
			await run({
				revise: {
					...correctHotelArea,
					previous: {
						...previous,
						items: [{ ...attractions, suggestions: [tip] }, ...rest],
					},
				},
			}),
			"ready",
		);

		expect(result.itinerary.todos).toMatchObject([
			{ id: "attractions-s1", title: "補上門票價格" },
		]);
	});

	it("更正一條查不到的資訊時，和一般假設一樣只重跑提出它的項目", async () => {
		const parkHours = {
			id: "attractions-a2",
			text: "查不到：公園開放時間（試過：官網）；先依需求的退路或同類設施的常見情況安排，出發前再確認",
			unobtainable: true,
		};
		const [attractions, ...rest] = previous.items as [
			PassedItem,
			...PassedItem[],
		];
		const { run, calls } = runtime({
			review: {
				attractions: [checksCorrection("attractions")],
			},
			integrate: [coversCorrection],
		});

		expectStatus(
			await run({
				revise: {
					previous: {
						items: [
							{
								...attractions,
								assumptions: [...attractions.assumptions, parkHours],
							},
							...rest,
						],
						assumptions: [
							...previous.assumptions,
							{ ...parkHours, affects: ["attractions"] },
						],
					},
					corrections: [
						{ assumptionId: "attractions-a2", correction: "公園 24 小時開放" },
					],
				},
			}),
			"ready",
		);

		expect(count(calls, "research", "attractions")).toBe(1);
		expect(count(calls, "research", "restaurants")).toBe(0);
		expect(count(calls, "research", "lodging")).toBe(0);
	});

	it("更正需求的 id 避開既有需求", async () => {
		const { run, calls } = runtime({
			review: {
				restaurants: [checksCorrection("restaurants", "owner-correction-2")],
				lodging: [checksCorrection("lodging", "owner-correction-2")],
			},
			integrate: [
				integration({
					coveredRequirementIds: [
						...allRequirementIds,
						"owner-correction-1",
						"owner-correction-2",
					],
				}),
			],
		});

		await run({
			requirements: {
				...requirements,
				requirements: [
					...requirements.requirements,
					{
						id: "owner-correction-1",
						text: "不坐夜車",
						appliesTo: ["attractions"],
					},
				],
			},
			revise: correctHotelArea,
		});

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("[owner-correction-2]");
	});

	it("重跑的項目沒有通過時，照研究審核的結果回傳", async () => {
		const { run } = runtime({
			review: { ...reviewsCorrection, lodging: [failing("lodging")] },
		});

		const result = expectStatus(
			await run({ revise: correctHotelArea }),
			"needs-owner-input",
		);

		expect(result.stuck.map((report) => report.itemId)).toEqual(["lodging"]);
	});

	it.each<[string, NonNullable<PlanInput["revise"]>, string]>([
		["沒有任何更正", { previous, corrections: [] }, "revise.corrections"],
		[
			"更正的假設不在上次結果中",
			{
				previous,
				corrections: [{ assumptionId: "no-such", correction: "飯店在新宿" }],
			},
			"revise.corrections.0.assumptionId",
		],
		[
			"上次結果的假設影響不存在的項目",
			{
				...correctHotelArea,
				previous: {
					...previous,
					assumptions: [{ ...hotelAreaAssumption, affects: ["tickets"] }],
				},
			},
			"revise.previous.assumptions.0.affects.0",
		],
		[
			"被更正的假設沒有影響任何項目",
			{
				...correctHotelArea,
				previous: {
					...previous,
					assumptions: [{ ...hotelAreaAssumption, affects: [] }],
				},
			},
			"revise.previous.assumptions.0.affects",
		],
		[
			"上次結果的假設編號重複",
			{
				...correctHotelArea,
				previous: {
					...previous,
					assumptions: [
						...previous.assumptions,
						{ ...hotelAreaAssumption, affects: [] },
					],
				},
			},
			"revise.previous.assumptions.2.id",
		],
		[
			"上次結果的項目不在套件中",
			{
				...correctHotelArea,
				previous: {
					...previous,
					items: [
						...previous.items,
						{ ...previousItem("tickets", []), itemId: "tickets" },
					],
				},
			},
			"revise.previous.items.3.itemId",
		],
		[
			"上次結果的項目重複",
			{
				...correctHotelArea,
				previous: {
					...previous,
					items: [...previous.items, ...previous.items.slice(0, 1)],
				},
			},
			"revise.previous.items.3.itemId",
		],
	])("%s時丟出列出問題的錯誤，且不派出 agent", async (_case, revise, path) => {
		const { run, calls } = runtime();

		await expect(run({ revise })).rejects.toThrow(path);
		expect(calls).toHaveLength(0);
	});
});

describe("接續卡住的規劃", () => {
	/** 規劃時 restaurants 卡住，其餘通過；回傳結果中通過的項目。 */
	async function stuckOnRestaurants(
		input: Partial<PlanInput> = {},
	): Promise<PassedItem[]> {
		const { run } = runtime({
			review: { restaurants: [failing("restaurants")] },
		});
		const stuck = expectStatus(await run(input), "needs-owner-input");
		return stuck.items.filter((item) => item.status === "passed");
	}

	const answered: RequirementList = {
		...requirements,
		requirements: [
			...requirements.requirements,
			{
				id: "walk-20min",
				text: "可以接受步行 20 分鐘",
				appliesTo: ["restaurants"],
			},
		],
	};

	/** 除了原本適用的需求，也確認 extra 的需求；審核結果的 requirementId 不能重複。 */
	function checks(itemId: string, extra: string[]): ReviewVerdict {
		const verdict = passing(itemId);
		const checked = new Set(applicable[itemId]);
		return {
			...verdict,
			checks: [
				...verdict.checks,
				...extra
					.filter((id) => !checked.has(id))
					.map((requirementId) => ({
						requirementId,
						met: true,
						evidence: "已確認",
					})),
			],
		};
	}

	it("接續的結果帶的是擁有者回答後的新需求清單，不是卡住時的舊清單", async () => {
		const passed = await stuckOnRestaurants();
		const { run } = runtime({
			review: { restaurants: [checks("restaurants", ["walk-20min"])] },
			integrate: [
				integration({
					coveredRequirementIds: [...allRequirementIds, "walk-20min"],
				}),
			],
		});

		const result = await run({
			requirements: answered,
			now: "2027-01-21T09:00:00+08:00",
			resume: { requirements, items: passed },
		});

		expect(result.requirements).toEqual(answered);
	});

	it("卡住的結果帶著已通過項目的完整結果與研究時間，接續時只重跑卡住的項目，其餘沿用再統整", async () => {
		const passed = await stuckOnRestaurants();
		expect(passed.map((item) => [item.itemId, item.researchedAt])).toEqual([
			["attractions", baseInput.now],
			["lodging", baseInput.now],
		]);
		const { run, calls } = runtime({
			review: { restaurants: [checks("restaurants", ["walk-20min"])] },
			integrate: [
				integration({
					coveredRequirementIds: [...allRequirementIds, "walk-20min"],
				}),
			],
		});

		const result = expectStatus(
			await run({
				requirements: answered,
				now: "2027-01-21T09:00:00+08:00",
				resume: { requirements, items: passed },
			}),
			"ready",
		);

		expect(count(calls, "research", "attractions")).toBe(0);
		expect(count(calls, "research", "lodging")).toBe(0);
		expect(count(calls, "research", "restaurants")).toBe(1);
		expect(count(calls, "integrate")).toBe(1);
		expect(result.resume).toEqual({
			status: "resumed",
			rerun: ["restaurants"],
		});
		expect(result.items.map((item) => item.itemId)).toEqual([
			"attractions",
			"restaurants",
			"lodging",
		]);
		expect(result.items[0]).toEqual(passed[0]);
		expect(result.items[1]?.researchedAt).toBe("2027-01-21T09:00:00+08:00");
		expect(result.stats.items.map((item) => item.reused)).toEqual([
			true,
			false,
			true,
		]);
		expectBalanced(result, calls);
	});

	it.each<[string, RequirementList["requirements"], string[]]>([
		[
			"需求文字改變",
			[
				...requirements.requirements.slice(0, 2),
				{
					id: "stroller",
					text: "景點要能推雙人嬰兒車",
					appliesTo: ["attractions"],
				},
			],
			["attractions", "restaurants"],
		],
		[
			"需求的適用項目改變",
			requirements.requirements.map((requirement) =>
				requirement.id === "kid-menu"
					? { ...requirement, appliesTo: ["lodging"] }
					: requirement,
			),
			["restaurants", "lodging"],
		],
		[
			"新增只適用某項目的需求",
			[
				...requirements.requirements,
				{ id: "quiet", text: "住宿要安靜", appliesTo: ["lodging"] },
			],
			["restaurants", "lodging"],
		],
		[
			"新增適用全部項目的需求",
			[
				...requirements.requirements,
				{ id: "quiet", text: "全程避開人潮", appliesTo: ["*"] },
			],
			["attractions", "restaurants", "lodging"],
		],
		["只刪除需求", requirements.requirements.slice(0, 2), ["restaurants"]],
	])(
		"%s時，重跑卡住的項目與受影響的已通過項目（刪除需求不影響）",
		async (_case, changed, rerun) => {
			const passed = await stuckOnRestaurants();
			const extra = ["kid-menu", "quiet"];
			const { run, calls } = runtime({
				review: {
					attractions: [checks("attractions", extra)],
					restaurants: [checks("restaurants", extra)],
					lodging: [checks("lodging", extra)],
				},
				integrate: [
					integration({
						coveredRequirementIds: [...allRequirementIds, "quiet"],
					}),
				],
			});

			const result = expectStatus(
				await run({
					requirements: { ...requirements, requirements: changed },
					resume: { requirements, items: passed },
				}),
				"ready",
			);

			expect(result.resume).toEqual({ status: "resumed", rerun });
			for (const item of pack.items) {
				expect(count(calls, "research", item.id)).toBe(
					rerun.includes(item.id) ? 1 : 0,
				);
			}
		},
	);

	it("需求的適用項目只換順序不算變更", async () => {
		const passed = await stuckOnRestaurants();
		const withAppliesTo = (appliesTo: string[]): RequirementList => ({
			...requirements,
			requirements: requirements.requirements.map((requirement) =>
				requirement.id === "kid-menu"
					? { ...requirement, appliesTo }
					: requirement,
			),
		});
		const { run } = runtime({
			review: { lodging: [checks("lodging", ["kid-menu"])] },
		});

		const result = await run({
			requirements: withAppliesTo(["lodging", "restaurants"]),
			resume: {
				requirements: withAppliesTo(["restaurants", "lodging"]),
				items: passed,
			},
		});

		expect(result.resume).toEqual({
			status: "resumed",
			rerun: ["restaurants"],
		});
	});

	it("受需求變更影響的已通過項目，研究員拿到上次的研究與變更的需求", async () => {
		const passed = await stuckOnRestaurants();
		const { run, calls } = runtime({
			review: { lodging: [checks("lodging", ["quiet"])] },
			integrate: [
				integration({ coveredRequirementIds: [...allRequirementIds, "quiet"] }),
			],
		});

		await run({
			requirements: {
				...requirements,
				requirements: [
					...requirements.requirements,
					{ id: "quiet", text: "住宿要安靜", appliesTo: ["lodging"] },
				],
			},
			resume: { requirements, items: passed },
		});

		const prompt = calls.find(
			(call) => call.role === "research" && call.itemId === "lodging",
		)?.prompt;
		expect(prompt).toContain("lodging 研究第 1 版");
		expect(prompt).toContain("需求有變更：[quiet] 住宿要安靜");
	});

	it("要沿用的項目中有研究時間距今超過 14 天的，不沿用任何項目，整份重新規劃，結果標明哪個項目過期", async () => {
		const passed = await stuckOnRestaurants();
		const { run, calls } = runtime();

		const result = expectStatus(
			await run({
				// 上次研究在 2027-01-20T09:00+08:00，14 天又 1 分鐘後
				now: "2027-02-03T10:01:00+09:00",
				resume: { requirements, items: passed },
			}),
			"ready",
		);

		expect(result.resume).toEqual({
			status: "expired",
			stale: [
				{ itemId: "attractions", researchedAt: baseInput.now },
				{ itemId: "lodging", researchedAt: baseInput.now },
			],
		});
		for (const item of pack.items) {
			expect(count(calls, "research", item.id)).toBe(1);
		}
		expect(result.stats.items.every((item) => !item.reused)).toBe(true);
	});

	it("接續後又卡住時，沿用的項目保留原本的研究時間，下次接續依那個時間判斷過期", async () => {
		const day0 = await stuckOnRestaurants();
		const day10 = "2027-01-30T09:00:00+08:00";
		const stillStuck = await stuckOnRestaurants({
			now: day10,
			resume: { requirements, items: day0 },
		});
		expect(stillStuck).toEqual(day0);
		const { run, calls } = runtime();

		const result = await run({
			now: "2027-02-09T09:00:00+08:00",
			resume: { requirements, items: stillStuck },
		});

		expect(result.resume).toEqual({
			status: "expired",
			stale: [
				{ itemId: "attractions", researchedAt: baseInput.now },
				{ itemId: "lodging", researchedAt: baseInput.now },
			],
		});
		expect(count(calls, "research")).toBe(3);
	});

	it("只有要重跑的項目研究時間過期時，其餘仍沿用", async () => {
		const passed = await stuckOnRestaurants();
		const old = passed.map((item) =>
			item.itemId === "lodging"
				? { ...item, researchedAt: "2026-12-01T09:00:00+08:00" }
				: item,
		);
		const { run, calls } = runtime({
			review: { lodging: [checks("lodging", ["quiet"])] },
			integrate: [
				integration({ coveredRequirementIds: [...allRequirementIds, "quiet"] }),
			],
		});

		const result = await run({
			requirements: {
				...requirements,
				requirements: [
					...requirements.requirements,
					{ id: "quiet", text: "住宿要安靜", appliesTo: ["lodging"] },
				],
			},
			resume: { requirements, items: old },
		});

		expect(result.resume).toEqual({
			status: "resumed",
			rerun: ["restaurants", "lodging"],
		});
		expect(count(calls, "research", "attractions")).toBe(0);
	});

	it("要沿用的項目研究時間距今剛好 14 天時仍沿用", async () => {
		const passed = await stuckOnRestaurants();
		const { run, calls } = runtime();

		const result = await run({
			now: "2027-02-03T09:00:00+08:00",
			resume: { requirements, items: passed },
		});

		expect(result.resume).toEqual({
			status: "resumed",
			rerun: ["restaurants"],
		});
		expect(count(calls, "research")).toBe(1);
	});

	it.each<[string, (passed: PassedItem[]) => Partial<PlanInput>, string]>([
		[
			"上次通過的項目不在套件中",
			(passed) => ({
				resume: {
					requirements,
					items: passed.map((item) => ({ ...item, itemId: "tickets" })),
				},
			}),
			"resume.items.0.itemId",
		],
		[
			"上次通過的項目重複",
			(passed) => ({
				resume: {
					requirements,
					items: [...passed, ...passed.slice(0, 1)],
				},
			}),
			"resume.items.2.itemId",
		],
		[
			"上次通過的項目研究時間晚於現在時間",
			(passed) => ({
				resume: {
					requirements,
					items: passed.map((item) => ({
						...item,
						researchedAt: "2027-01-20T09:00:01+08:00",
					})),
				},
			}),
			"resume.items.0.researchedAt",
		],
		[
			"同時要求修正假設",
			(passed) => ({
				resume: { requirements, items: passed },
				revise: {
					previous: { items: passed, assumptions: [] },
					corrections: [{ assumptionId: "x", correction: "y" }],
				},
			}),
			"resume",
		],
	])("%s時丟出列出問題的錯誤，且不派出 agent", async (_case, input, path) => {
		const passed = await stuckOnRestaurants();
		const { run, calls } = runtime();

		await expect(run(input(passed))).rejects.toThrow(path);
		expect(calls).toHaveLength(0);
	});
});

describe("研究與審核沒有全部通過", () => {
	it("有項目卡住時原樣回傳需要擁有者回答，不統整", async () => {
		const { run, calls } = runtime({
			review: { restaurants: [failing("restaurants")] },
		});

		const result = expectStatus(await run(), "needs-owner-input");

		expect(result.stuck.map((report) => report.itemId)).toEqual([
			"restaurants",
		]);
		expect(count(calls, "integrate")).toBe(0);
	});

	it("研究階段撞到 agent 上限時原樣回傳，不統整", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(
			await run({ limits: { maxAgents: 3 } }),
			"agent-limit-reached",
		);

		expect(result.stats.agents).toBe(3);
		expect(count(calls, "integrate")).toBe(0);
	});
});

describe("缺漏退回", () => {
	it("統整結果漏掉只適用某項目的需求時，程式偵測到並只退回該項目重查，再統整", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ coveredRequirementIds: ["kid-nap", "stroller"] }),
				integration(),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research", "restaurants")).toBe(2);
		expect(count(calls, "research", "attractions")).toBe(1);
		expect(count(calls, "research", "lodging")).toBe(1);
		expect(
			result.items.find((item) => item.itemId === "restaurants")?.research,
		).toEqual(researchFor("restaurants", 2));
		expect(result.stats.agents).toBe(10);
	});

	it("統整提示詞規定：缺漏要求項目改地點或時間時，要寫明重查必須遵守的限制條件（#94）", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt =
			calls.find((call) => call.role === "integrate")?.prompt ?? "";
		expect(prompt).toContain(constraintKinds);
		expect(prompt).toContain("越界的重查結果會被退回");
	});

	it("統整員自稱涵蓋但沒列出的需求仍算漏掉；不認得的需求 id 不影響判斷", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({
					coveredRequirementIds: ["kid-nap", "kid-menu", "not-a-requirement"],
				}),
				integration(),
			],
		});

		expectStatus(await run(), "ready");

		expect(count(calls, "research", "attractions")).toBe(2);
		expect(count(calls, "research", "restaurants")).toBe(1);
	});

	it("統整員回報的缺漏退回對應項目，且只重跑那些項目", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({
					gaps: [
						{ itemId: "lodging", problem: "住宿離第一天的景點太遠" },
						{ itemId: "attractions", problem: "第二天景點沒有休息時間" },
					],
				}),
				integration(),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "research", "lodging")).toBe(2);
		expect(count(calls, "review", "lodging")).toBe(2);
		expect(count(calls, "research", "attractions")).toBe(2);
		expect(count(calls, "research", "restaurants")).toBe(1);
		expect(count(calls, "review", "restaurants")).toBe(1);
		expect(result.items.map((item) => item.itemId)).toEqual([
			"attractions",
			"restaurants",
			"lodging",
		]);
	});

	it("適用全部項目的需求沒被涵蓋時，退回統整員指定的項目", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({
					coveredRequirementIds: ["kid-menu", "stroller"],
					gaps: [
						{
							itemId: "restaurants",
							requirementId: "kid-nap",
							problem: "午餐排在午睡時段",
						},
					],
				}),
				integration(),
			],
		});

		expectStatus(await run(), "ready");

		expect(count(calls, "research", "restaurants")).toBe(2);
		expect(count(calls, "research", "attractions")).toBe(1);
		expect(count(calls, "research", "lodging")).toBe(1);
	});

	it("適用全部項目的需求沒被涵蓋且統整員沒指定項目時，不重查任何項目，用掉一次統整", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ coveredRequirementIds: ["kid-menu", "stroller"] }),
				integration(),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research")).toBe(3);
		expect(result.stats.agents).toBe(8);
	});

	it("缺漏歸屬全部項目或不存在的項目時不能退回，用掉一次統整", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({
					gaps: [
						{ itemId: "*", problem: "總花費超出預算" },
						{ itemId: "tickets", problem: "沒有門票資訊" },
					],
				}),
				integration(),
			],
		});

		expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research")).toBe(3);
	});
});

describe("統整次數上限", () => {
	it("預設統整 2 次仍有缺漏時，狀態為需要擁有者決定取捨，列出最後一次的未解決問題", async () => {
		const last = integration({
			coveredRequirementIds: ["kid-menu", "stroller"],
			gaps: [{ itemId: "*", problem: "總花費超出預算" }],
		});
		const { run, calls } = runtime({ integrate: [last] });

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(count(calls, "integrate")).toBe(2);
		expect(result.unresolved).toEqual([
			{ itemId: "*", problem: "總花費超出預算" },
			{
				itemId: "*",
				problem: "需求 [kid-nap] 沒有被行程涵蓋：小孩每天 13:00 午睡",
			},
		]);
		expect(result.lastIntegration).toEqual(last);
		expect(result.items).toHaveLength(3);
		expect(result.stats.agents).toBe(8);
	});

	it("統整次數上限可由呼叫端調整", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "*", problem: "超出預算" }] }),
			],
		});

		expectStatus(
			await run({ limits: { maxIntegrationPasses: 3 } }),
			"needs-owner-decision",
		);

		expect(count(calls, "integrate")).toBe(3);
	});

	it("最後一次統整仍有可退回的缺漏時，不再重查，直接請擁有者決定", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({
					gaps: [{ itemId: "lodging", problem: "住宿離景點太遠" }],
				}),
			],
		});

		const result = expectStatus(
			await run({ limits: { maxIntegrationPasses: 1 } }),
			"needs-owner-decision",
		);

		expect(result.unresolved).toEqual([
			{ itemId: "lodging", problem: "住宿離景點太遠" },
		]);
		expect(count(calls, "research", "lodging")).toBe(1);
	});

	it.each([0, -1, 1.5])(
		"統整次數上限 %s 不是正整數時丟出錯誤且不派出 agent",
		async (value) => {
			const { run, calls } = runtime();

			await expect(
				run({ limits: { maxIntegrationPasses: value } }),
			).rejects.toThrow(RangeError);
			expect(calls).toHaveLength(0);
		},
	);
});

describe("統整員沒有回傳合格結果", () => {
	// 缺 gaps 與 assumptionSources：驗證錯誤的欄位路徑固定
	const malformed = { itinerary, coveredRequirementIds: [] };

	it("格式不符時，同一次統整附上錯誤與上次結果請統整員修正，修正後合格就回傳行程", async () => {
		const { run, calls } = runtime({ integrate: [malformed, integration()] });

		const result = expectStatus(await run(), "ready");

		const [first, fix] = calls.filter((call) => call.role === "integrate");
		expect(fix?.prompt).toContain(first?.prompt);
		expect(fix?.prompt).toContain(
			"- gaps：Invalid input: expected array, received undefined",
		);
		expect(fix?.prompt).toContain(
			"- assumptionSources：Invalid input: expected array, received undefined",
		);
		expect(fix?.prompt).toContain(JSON.stringify(malformed));
		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research")).toBe(3);
		expect(result.stats).toMatchObject({
			agents: 8,
			wastedAgents: 1,
			integrations: 1,
		});
		expectBalanced(result, calls);
	});

	it("沒回傳結果時同樣請統整員修正，提示標明根層級與上次回傳的 null", async () => {
		const { run, calls } = runtime({ integrate: [undefined, integration()] });

		expectStatus(await run(), "ready");

		const fix = calls.filter((call) => call.role === "integrate")[1];
		expect(fix?.prompt).toContain(
			"- （根層級）：Invalid input: expected object, received undefined",
		);
		expect(fix?.prompt).toContain("null");
		expect(count(calls, "integrate")).toBe(2);
	});

	it("修正後仍不合格，未解決問題逐條列出驗證錯誤，兩次呼叫都算浪費", async () => {
		const { run, calls } = runtime({ integrate: [malformed, malformed] });

		const result = expectStatus(
			await run({ limits: { maxIntegrationPasses: 1 } }),
			"needs-owner-decision",
		);

		expect(result.unresolved.length).toBeGreaterThanOrEqual(2);
		for (const problem of result.unresolved) {
			expect(problem.itemId).toBe("*");
			expect(problem.problem).toMatch(/^統整員回傳的結果不符合格式：/);
		}
		expect(result.unresolved.map((u) => u.problem)).toContain(
			"統整員回傳的結果不符合格式：gaps：Invalid input: expected array, received undefined",
		);
		expect(result.lastIntegration).toBeNull();
		expect(count(calls, "integrate")).toBe(2);
		expect(result.stats).toMatchObject({
			agents: 8,
			wastedAgents: 2,
			integrations: 1,
		});
		expectBalanced(result, calls);
	});

	it("第一次統整修正後仍不合格時，第二次統整的提示帶著具體錯誤", async () => {
		const { run, calls } = runtime({
			integrate: [malformed, malformed, integration()],
		});

		const result = expectStatus(await run(), "ready");

		const integrators = calls.filter((call) => call.role === "integrate");
		expect(integrators).toHaveLength(3);
		expect(integrators[2]?.prompt).toContain(
			"統整員回傳的結果不符合格式：gaps",
		);
		expect(result.stats).toMatchObject({
			agents: 9,
			wastedAgents: 2,
			integrations: 2,
		});
		expectBalanced(result, calls);
	});

	it("格式修正不佔用統整次數，最後一次統整修正後合格仍可回傳行程", async () => {
		const { run, calls } = runtime({ integrate: [malformed, integration()] });

		const result = expectStatus(
			await run({ limits: { maxIntegrationPasses: 1 } }),
			"ready",
		);

		expect(result.stats.integrations).toBe(1);
		expect(count(calls, "integrate")).toBe(2);
	});

	it("修正時 agent 用完就照常停下，項目維持通過", async () => {
		const { run, calls } = runtime({ integrate: [malformed, integration()] });

		// 研究與審核共 6 個，第 7 個是統整，第 8 個（格式修正）超過上限
		const result = expectStatus(
			await run({ limits: { maxAgents: 7 } }),
			"agent-limit-reached",
		);

		expect(count(calls, "integrate")).toBe(1);
		expect(result.stats.agents).toBe(7);
		expect(result.stats.integrations).toBe(1);
		expect(result.stats.wastedAgents).toBe(1);
		expectBalanced(result, calls);
	});
});

describe("統整與重查的 agent 上限", () => {
	it("統整時撞到上限，回報為撞到上限，項目維持通過且沒有卡住項目", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(
			await run({ limits: { maxAgents: 6 } }),
			"agent-limit-reached",
		);

		expect(result.stats.agents).toBe(6);
		expect(result.stuck).toEqual([]);
		expect(result.items.map((item) => item.status)).toEqual([
			"passed",
			"passed",
			"passed",
		]);
		expect(count(calls, "integrate")).toBe(0);
	});

	it("統整 agent 因其他原因丟出例外時不誤報為撞到上限", async () => {
		const { run } = runtime({
			integrate: [() => Promise.reject(new Error("連線中斷"))],
		});

		await expect(run()).rejects.toThrow("連線中斷");
	});

	it("重查時撞到上限，回報為撞到上限，被中斷的項目保留上一版研究", async () => {
		const { run } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "lodging", problem: "離景點太遠" }] }),
			],
		});

		const result = expectStatus(
			await run({ limits: { maxAgents: 7 } }),
			"agent-limit-reached",
		);

		expect(result.stats.agents).toBe(7);
		expect(result.stuck).toEqual([]);
		expect(result.items.find((item) => item.itemId === "lodging")).toEqual({
			itemId: "lodging",
			status: "interrupted",
			lastAttempt: { research: researchFor("lodging", 1), verdict: null },
		});
		expect(
			result.items
				.filter((item) => item.itemId !== "lodging")
				.map((item) => item.status),
		).toEqual(["passed", "passed"]);
	});

	it("重查的項目卡住時，回報需要擁有者回答並彙整卡住項目，不再統整", async () => {
		const { run, calls } = runtime({
			review: { lodging: [passing("lodging"), failing("lodging")] },
			integrate: [
				integration({ gaps: [{ itemId: "lodging", problem: "離景點太遠" }] }),
			],
		});

		const result = expectStatus(await run(), "needs-owner-input");

		// 退回後是新的研究審核迴圈，第 1 輪不和退回前通過的那一輪比較進展
		expect(result.stuck).toEqual([
			{
				itemId: "lodging",
				stopReason: "no-progress",
				questions: ["可以接受步行 20 分鐘嗎"],
				problems: ["補上營業時間的來源"],
			},
		]);
		expect(
			result.items
				.filter((item) => item.itemId !== "lodging")
				.map((item) => item.status),
		).toEqual(["passed", "passed"]);
		expect(count(calls, "integrate")).toBe(1);
	});
});

describe("審核問題分級", () => {
	it("只剩查不到的資訊時照樣通過，查不到的資訊接在審核假設之後轉成待確認的假設", async () => {
		const { run, calls } = runtime({
			review: {
				attractions: [
					{
						...assuming("attractions", ["當天不下雨"]),
						unobtainable: [
							{
								text: "隅田公園的開放時間",
								triedSources: ["墨田區官網", "東京都公園協會"],
							},
						],
					},
				],
			},
		});

		const result = expectStatus(await run(), "ready");

		const unobtainableText =
			"查不到：隅田公園的開放時間（試過：墨田區官網、東京都公園協會）；先依需求的退路或同類設施的常見情況安排，出發前再確認";
		expect(count(calls, "research", "attractions")).toBe(1);
		expect(result.assumptions).toEqual([
			{
				id: "attractions-a1",
				text: "當天不下雨",
				affects: ["attractions"],
				unobtainable: false,
			},
			{
				id: "attractions-a2",
				text: unobtainableText,
				affects: ["attractions"],
				unobtainable: true,
			},
		]);
		// 統整員沒合併的審核假設也要出現在行程資料裡
		expect(result.itinerary.assumptions).toEqual([
			{ id: "attractions-a1", text: "當天不下雨" },
			{ id: "attractions-a2", text: unobtainableText },
		]);
	});

	it("統整員把查不到的資訊合併改寫後，規劃結果仍標示這條假設含查不到的資訊", async () => {
		const { run } = runtime({
			review: {
				attractions: [
					{
						...passing("attractions"),
						unobtainable: [{ text: "公園開放時間", triedSources: ["官網"] }],
					},
				],
			},
			integrate: [
				integration({
					itinerary: {
						...itinerary,
						assumptions: [{ id: "park-hours", text: "公園應為全天開放" }],
					},
					assumptionSources: [
						{ assumptionId: "park-hours", from: ["attractions-a1"] },
					],
				}),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.assumptions).toEqual([
			{
				id: "park-hours",
				text: "公園應為全天開放",
				affects: ["attractions"],
				unobtainable: true,
			},
		]);
	});

	it("有需求沒達成時，即使審核員判通過並只列查不到與補充建議，仍退回重查", async () => {
		const unmetButClaimingPass: ReviewVerdict = {
			...failing("attractions"),
			pass: true,
			fixes: [],
			questionsForOwner: [],
			unobtainable: [{ text: "休館日", triedSources: ["官網"] }],
			suggestions: ["補上門票價格"],
		};
		const { run, calls } = runtime({
			review: { attractions: [unmetButClaimingPass, passing("attractions")] },
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "research", "attractions")).toBe(2);
		expect(result.assumptions).toEqual([]);
		expect(result.itinerary.todos).toEqual([]);
	});

	it("統計依各項目最後一份審核結果記錄各級問題的條數，卡住的項目也記錄", async () => {
		const { run } = runtime({
			review: {
				attractions: [
					{
						...assuming("attractions", ["當天不下雨"]),
						unobtainable: [{ text: "休館日", triedSources: ["官網"] }],
						suggestions: ["補上門票價格", "補上停車資訊"],
					},
				],
				restaurants: [failing("restaurants")],
			},
		});

		const result = expectStatus(await run(), "needs-owner-input");

		const issues = Object.fromEntries(
			result.stats.items.map((item) => [item.itemId, item.issues]),
		);
		expect(issues).toEqual({
			attractions: {
				unmetRequirements: 0,
				fixes: 0,
				questionsForOwner: 0,
				unobtainable: 1,
				suggestions: 2,
				assumptions: 1,
			},
			restaurants: {
				unmetRequirements: 2,
				fixes: 1,
				questionsForOwner: 1,
				unobtainable: 0,
				suggestions: 0,
				assumptions: 0,
			},
			lodging: {
				unmetRequirements: 0,
				fixes: 0,
				questionsForOwner: 0,
				unobtainable: 0,
				suggestions: 0,
				assumptions: 0,
			},
		});
	});

	it("統整員的行前待辦 id 與補充建議編號撞名時，當成統整問題再統整一次", async () => {
		const clashing: Itinerary = {
			...itinerary,
			todos: [
				{
					id: "restaurants-s1",
					title: "預約餐廳",
					links: [],
					provenance: { status: "inferred", sources: [] },
				},
			],
		};
		const { run, calls } = runtime({
			review: {
				restaurants: [
					{ ...passing("restaurants"), suggestions: ["補上兒童椅的數量"] },
				],
			},
			integrate: [integration({ itinerary: clashing }), integration()],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(result.itinerary.todos.map((todo) => todo.id)).toEqual([
			"restaurants-s1",
		]);
		const second = calls.filter((call) => call.role === "integrate")[1];
		expect(second?.prompt).toContain("restaurants-s1");
	});

	it("只剩補充建議時照樣通過，每條建議由程式加進行程的行前待辦，標為待確認", async () => {
		const { run, calls } = runtime({
			review: {
				restaurants: [
					{
						...passing("restaurants"),
						suggestions: ["補上兒童椅的數量", "補上公休日的來源"],
					},
				],
			},
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "research", "restaurants")).toBe(1);
		expect(result.itinerary.todos).toEqual([
			{
				id: "restaurants-s1",
				title: "補上兒童椅的數量",
				detail: "審核員對「餐廳」的補充建議，出發前確認",
				links: [],
				provenance: {
					status: "unconfirmed",
					sources: [],
					note: "審核員的補充建議，尚未查證",
				},
			},
			{
				id: "restaurants-s2",
				title: "補上公休日的來源",
				detail: "審核員對「餐廳」的補充建議，出發前確認",
				links: [],
				provenance: {
					status: "unconfirmed",
					sources: [],
					note: "審核員的補充建議，尚未查證",
				},
			},
		]);
	});
});

describe("規劃統計", () => {
	it("ready 時記錄每個項目的輪數、是否通過與 agent 數，以及整次的 agent 總數與統整次數", async () => {
		const { run, calls } = runtime({
			review: { restaurants: [failing("restaurants"), passing("restaurants")] },
		});

		const result = expectStatus(await run(), "ready");

		expect(result.stats).toEqual({
			agents: 9,
			wastedAgents: 2,
			integrations: 1,
			items: [
				itemStats("attractions"),
				itemStats("restaurants", {
					totalRounds: 2,
					passedFirstRound: false,
					agents: 4,
					wastedAgents: 2,
				}),
				itemStats("lodging"),
			],
			information: { verified: 0, inferred: 0, unconfirmed: 0 },
		});
		expect(result).not.toHaveProperty("agentsUsed");
		expectBalanced(result, calls);
	});

	it("ready 時計算實用資訊、待辦、時間表與雨天備案中各資訊狀態的筆數", async () => {
		// 3 筆實用資訊、2 筆待辦、5 段時間表與 1 個雨天備案
		const tokyoFamily = JSON.parse(
			readFileSync(
				join(
					import.meta.dirname,
					"../../fixtures/contracts/itinerary/valid/tokyo-family.json",
				),
				"utf8",
			),
		) as Itinerary;
		const { run } = runtime({
			integrate: [
				integration({
					itinerary: {
						...tokyoFamily,
						budgetSummary: itinerary.budgetSummary,
					},
				}),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.stats.information).toEqual({
			verified: 8,
			inferred: 2,
			unconfirmed: 1,
		});
	});

	it("通過審核後被統整退回重查的項目，被退回的那一輪也算無效花費，最終結果不是第 1 輪的", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "lodging", problem: "離景點太遠" }] }),
				integration(),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.stats).toMatchObject({
			agents: 10,
			wastedAgents: 3,
			integrations: 2,
			items: [
				itemStats("attractions"),
				itemStats("restaurants"),
				itemStats("lodging", {
					totalRounds: 2,
					passedFirstRound: false,
					agents: 4,
					wastedAgents: 2,
				}),
			],
		});
		expectBalanced(result, calls);
	});

	it("項目卡住時，沒通過的每一輪都算無效花費，沒有行程所以不計資訊狀態", async () => {
		const { run, calls } = runtime({
			review: {
				// 需求都已達成、只剩阻擋問題時不判斷進展，會跑滿輪數
				restaurants: [
					{ ...failing("restaurants"), checks: passing("restaurants").checks },
				],
			},
		});

		const result = expectStatus(await run(), "needs-owner-input");

		expect(result.stats).toEqual({
			agents: 10,
			wastedAgents: 6,
			integrations: 0,
			items: [
				itemStats("attractions"),
				itemStats("restaurants", {
					status: "stuck",
					totalRounds: 3,
					passedFirstRound: false,
					agents: 6,
					wastedAgents: 6,
					issues: { ...noIssues, fixes: 1, questionsForOwner: 1 },
					stopReason: "max-rounds",
				}),
				itemStats("lodging"),
			],
			information: null,
		});
		expectBalanced(result, calls);
	});

	it("研究員沒回傳合格結果的那一輪只派出研究員，也算無效花費", async () => {
		const { run, calls } = runtime({
			research: { restaurants: [null, researchFor("restaurants", 2)] },
		});

		const result = expectStatus(await run(), "ready");

		expect(result.stats.items[1]).toEqual(
			itemStats("restaurants", {
				totalRounds: 2,
				passedFirstRound: false,
				agents: 3,
				wastedAgents: 1,
			}),
		);
		expect(result.stats.wastedAgents).toBe(1);
		expectBalanced(result, calls);
	});

	it("研究時撞到 agent 上限，被中斷的那一輪只計已派出的 agent", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(
			await run({ limits: { maxAgents: 3 } }),
			"agent-limit-reached",
		);

		const interrupted = itemStats("", {
			status: "interrupted",
			passedFirstRound: false,
			agents: 1,
			wastedAgents: 1,
			// 只派出研究員，還沒有審核結果
			issues: null,
		});
		expect(result.stats).toEqual({
			agents: 3,
			wastedAgents: 3,
			integrations: 0,
			items: pack.items.map(({ id }) => ({ ...interrupted, itemId: id })),
			information: null,
		});
		expectBalanced(result, calls);
	});

	it("重查時撞到 agent 上限，沒派出 agent 的那一輪不算，被退回的那一輪算無效花費", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "lodging", problem: "離景點太遠" }] }),
			],
		});

		const result = expectStatus(
			await run({ limits: { maxAgents: 7 } }),
			"agent-limit-reached",
		);

		expect(result.stats).toMatchObject({
			agents: 7,
			wastedAgents: 3,
			integrations: 1,
			items: [
				itemStats("attractions"),
				itemStats("restaurants"),
				itemStats("lodging", {
					status: "interrupted",
					passedFirstRound: false,
					wastedAgents: 2,
					// 重查那一輪還沒拿到審核結果就撞到上限
					issues: null,
				}),
			],
		});
		expectBalanced(result, calls);
	});

	it("統整有缺漏（gaps）而失敗的那次統整，算無效花費", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "*", problem: "動線衝突" }] }),
				integration(),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.stats).toMatchObject({
			agents: 8,
			wastedAgents: 1,
			integrations: 2,
		});
		expectBalanced(result, calls);
	});

	it("統整用完次數仍有缺漏時，每次統整都算無效花費", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "*", problem: "動線衝突" }] }),
			],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.stats).toMatchObject({
			agents: 8,
			wastedAgents: 2,
			integrations: 2,
			information: null,
		});
		expectBalanced(result, calls);
	});

	it("沒有進展而提早停的項目，統計標明提早停，只計實際跑過的輪", async () => {
		const { run, calls } = runtime({
			review: { restaurants: [failing("restaurants")] },
		});

		const result = expectStatus(await run(), "needs-owner-input");

		expect(result.stats.items[1]).toEqual(
			itemStats("restaurants", {
				status: "stuck",
				totalRounds: 2,
				passedFirstRound: false,
				agents: 4,
				wastedAgents: 4,
				issues: failingIssues("restaurants"),
				stopReason: "no-progress",
			}),
		);
		expectBalanced(result, calls);
	});

	it("研究流程異常中止的項目，已派出的 agent 照算", async () => {
		let researched = false;
		const { run, calls } = runtime({
			review: {
				restaurants: [
					() => {
						researched = true;
						return Promise.reject(new Error("連線中斷"));
					},
				],
			},
		});

		const result = expectStatus(await run(), "needs-owner-input");

		expect(researched).toBe(true);
		expect(result.stats.items[1]).toEqual(
			itemStats("restaurants", {
				status: "stuck",
				passedFirstRound: false,
				wastedAgents: 2,
				issues: null,
				stopReason: "aborted",
			}),
		);
		expectBalanced(result, calls);
	});
});

describe("結果帶上這次用的需求清單", () => {
	it("一般 ready 的結果帶著輸入的需求清單", async () => {
		const { run } = runtime();

		const result = expectStatus(await run(), "ready");

		expect(result.requirements).toEqual(requirements);
	});

	it("卡住（needs-owner-input）的結果也帶著需求清單", async () => {
		const { run } = runtime({
			review: { restaurants: [failing("restaurants")] },
		});

		const result = expectStatus(await run(), "needs-owner-input");

		expect(result.requirements).toEqual(requirements);
	});

	it("needs-owner-decision 的結果也帶著需求清單", async () => {
		const { run } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "*", problem: "總花費超出預算" }] }),
			],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.requirements).toEqual(requirements);
	});

	it("agent-limit-reached 的結果也帶著需求清單", async () => {
		const { run } = runtime();

		const result = expectStatus(
			await run({ limits: { maxAgents: 6 } }),
			"agent-limit-reached",
		);

		expect(result.requirements).toEqual(requirements);
	});
});

describe("項目依賴", () => {
	const withTransit = { pack: packWithTransit };
	const transitIds = ["attractions", "restaurants", "lodging", "transit"];

	function passedItem(
		itemId: string,
		researchedAt = baseInput.now,
	): PassedItem {
		return {
			itemId,
			status: "passed",
			rounds: 1,
			researchedAt,
			research: { summary: `${itemId} 上次的研究`, entries: [] },
			verdict: passing(itemId),
			assumptions: [],
			suggestions: [],
		};
	}

	it("交通的提示詞帶著景點的研究結果，結果與統計包含交通", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(await run(withTransit), "ready");

		expect(result.items.map((item) => item.itemId)).toEqual(transitIds);
		const transitPrompt = calls.find(
			(c) => c.role === "research" && c.itemId === "transit",
		)?.prompt;
		expect(transitPrompt).toContain("attractions 研究第 1 版");
		expectBalanced(result, calls);
	});

	it("景點沒通過時結果與統計標明交通依賴沒通過，沒有花 agent", async () => {
		const { run, calls } = runtime({
			review: { attractions: [failing("attractions")] },
		});

		const result = expectStatus(await run(withTransit), "needs-owner-input");

		expect(result.stuck.find((s) => s.itemId === "transit")).toMatchObject({
			stopReason: "dependency-not-passed",
			questions: [],
		});
		expect(result.stats.items.find((i) => i.itemId === "transit")).toEqual(
			itemStats("transit", {
				status: "stuck",
				totalRounds: 0,
				passedFirstRound: false,
				agents: 0,
				wastedAgents: 0,
				issues: null,
				stopReason: "dependency-not-passed",
			}),
		);
		expectBalanced(result, calls);
	});

	it("統整退回景點時，交通跟著重查並拿到景點新的研究結果，退回交通本身則只重查交通", async () => {
		const gap = (itemId: string) =>
			integration({ gaps: [{ itemId, problem: "第二天沒有休息時間" }] });
		const sights = runtime({ integrate: [gap("attractions"), integration()] });

		const result = expectStatus(await sights.run(withTransit), "ready");

		expect(count(sights.calls, "research", "attractions")).toBe(2);
		expect(count(sights.calls, "research", "transit")).toBe(2);
		expect(count(sights.calls, "research", "restaurants")).toBe(1);
		const second = sights.calls.filter(
			(c) => c.role === "research" && c.itemId === "transit",
		)[1]?.prompt;
		expect(second).toContain("attractions 研究第 2 版");
		expect(second).toContain("依賴的項目「景點」重新研究了");
		expect(second).toContain("transit 研究第 1 版");
		expect(
			result.stats.items.find((i) => i.itemId === "transit"),
		).toMatchObject({ totalRounds: 2, agents: 4, wastedAgents: 2 });
		expectBalanced(result, sights.calls);

		const transit = runtime({ integrate: [gap("transit"), integration()] });
		expectStatus(await transit.run(withTransit), "ready");
		expect(count(transit.calls, "research", "transit")).toBe(2);
		expect(count(transit.calls, "research", "attractions")).toBe(1);
	});

	it("退回重查時景點沒通過，交通不再重查，回報需要擁有者回答", async () => {
		const { run, calls } = runtime({
			integrate: [
				integration({ gaps: [{ itemId: "attractions", problem: "太趕" }] }),
			],
			review: { attractions: [passing("attractions"), failing("attractions")] },
		});

		const result = expectStatus(await run(withTransit), "needs-owner-input");

		expect(count(calls, "research", "transit")).toBe(1);
		expect(result.stuck.map((s) => [s.itemId, s.stopReason])).toContainEqual([
			"transit",
			"dependency-not-passed",
		]);
	});

	describe("修改行程", () => {
		const hotelAssumption = (affects: string[]) => ({
			...hotelAreaAssumption,
			affects,
		});
		const previousItems = transitIds.map((id) =>
			passedItem(id, "2027-01-10T09:00:00+08:00"),
		);
		const correct = (affects: string[]): NonNullable<PlanInput["revise"]> => ({
			previous: {
				items: previousItems,
				assumptions: [hotelAssumption(affects)],
			},
			corrections: [{ assumptionId: "hotel-area", correction: "飯店在新宿" }],
		});
		function reviewsCorrection(itemId: string) {
			const verdict = passing(itemId);
			return {
				[itemId]: [
					{
						...verdict,
						checks: [
							...verdict.checks,
							{
								requirementId: "owner-correction-1",
								met: true,
								evidence: "已改以新宿安排",
							},
						],
					},
				],
			};
		}
		const covered = integration({
			coveredRequirementIds: [...allRequirementIds, "owner-correction-1"],
		});

		it("更正影響景點時，交通跟著重跑，其餘項目沿用", async () => {
			const { run, calls } = runtime({
				review: reviewsCorrection("attractions"),
				integrate: [covered],
			});

			const result = expectStatus(
				await run({ ...withTransit, revise: correct(["attractions"]) }),
				"ready",
			);

			expect(count(calls, "research", "attractions")).toBe(1);
			expect(count(calls, "research", "transit")).toBe(1);
			expect(count(calls, "research", "restaurants")).toBe(0);
			expect(result.stats.items.map((i) => [i.itemId, i.reused])).toEqual([
				["attractions", false],
				["restaurants", true],
				["lodging", true],
				["transit", false],
			]);
			expectBalanced(result, calls);
		});

		it("更正只影響交通時，景點不重跑，交通拿到沿用的景點研究結果", async () => {
			const { run, calls } = runtime({
				review: reviewsCorrection("transit"),
				integrate: [covered],
			});

			expectStatus(
				await run({ ...withTransit, revise: correct(["transit"]) }),
				"ready",
			);

			expect(count(calls, "research", "attractions")).toBe(0);
			expect(
				calls.find((c) => c.role === "research" && c.itemId === "transit")
					?.prompt,
			).toContain("attractions 上次的研究");
		});

		it("舊的規劃結果沒有交通時不報錯，交通當成新項目從頭研究", async () => {
			const old = correct(["restaurants"]);
			old.previous.items = old.previous.items.filter(
				(i) => i.itemId !== "transit",
			);
			const { run, calls } = runtime({
				review: reviewsCorrection("restaurants"),
				integrate: [covered],
			});

			const result = expectStatus(
				await run({ ...withTransit, revise: old }),
				"ready",
			);

			expect(count(calls, "research", "transit")).toBe(1);
			expect(count(calls, "research", "attractions")).toBe(0);
			expect(result.items.map((i) => i.itemId)).toEqual(transitIds);
		});
	});

	describe("接續規劃", () => {
		const resumeFrom = (items: PassedItem[]) => ({
			requirements,
			items,
		});

		it("上次景點卡住、交通因此沒研究，接續時兩者都重跑，景點先、交通後", async () => {
			const stuck = runtime({
				review: { attractions: [failing("attractions")] },
			});
			const first = expectStatus(
				await stuck.run(withTransit),
				"needs-owner-input",
			);
			const passed = first.items.filter((i) => i.status === "passed");
			expect(passed.map((i) => i.itemId)).toEqual(["restaurants", "lodging"]);

			const { run } = runtime();
			const result = expectStatus(
				await run({ ...withTransit, resume: resumeFrom(passed) }),
				"ready",
			);

			expect(result.resume).toEqual({
				status: "resumed",
				rerun: ["attractions", "transit"],
			});
		});

		it("需求變更讓景點重跑時，上次已通過的交通也重跑，且不因研究時間過舊而整份重來", async () => {
			const items = [
				passedItem("attractions"),
				passedItem("restaurants"),
				passedItem("lodging"),
				passedItem("transit", "2027-01-01T09:00:00+08:00"),
			];
			const changed: RequirementList = {
				...requirements,
				requirements: requirements.requirements.map((r) =>
					r.id === "stroller" ? { ...r, text: "景點要能推雙人嬰兒車" } : r,
				),
			};
			const { run, calls } = runtime();

			const result = expectStatus(
				await run({
					...withTransit,
					requirements: changed,
					now: "2027-01-20T09:00:00+08:00",
					resume: resumeFrom(items),
				}),
				"ready",
			);

			expect(result.resume).toEqual({
				status: "resumed",
				rerun: ["attractions", "transit"],
			});
			expect(count(calls, "research", "restaurants")).toBe(0);
			const transitPrompt = calls.find(
				(c) => c.role === "research" && c.itemId === "transit",
			)?.prompt;
			expect(transitPrompt).toContain("transit 上次的研究");
			expect(transitPrompt).toContain("依賴的項目「景點」重新研究了");
		});
	});
});

type Money = NonNullable<Itinerary["days"][number]["timeline"][number]["cost"]>;

function money(home: number, currency = "TWD"): Money {
	return {
		local: { amount: home * 5, currency: "JPY" },
		home: { amount: home, currency },
		rateDate: "2027-01-20",
	};
}

function withBudgetSummary(
	changes: Partial<NonNullable<Itinerary["budgetSummary"]>>,
	days: Itinerary["days"] = itinerary.days,
): IntegrationResult {
	const { budgetSummary } = itinerary;
	if (!budgetSummary) throw new Error("測試用行程要有預算摘要");
	return integration({
		itinerary: {
			...itinerary,
			days,
			budgetSummary: { ...budgetSummary, ...changes },
		},
	});
}

describe("擁有者提供的資訊來源", () => {
	function withRequirementSource(requirementId: string): IntegrationResult {
		return integration({
			itinerary: {
				...itinerary,
				practicalInfo: [
					{
						id: "insurance-claim",
						category: "insurance",
						title: "旅遊保險理賠專線",
						phone: "+886-2-0000-0000",
						provenance: { status: "verified", sources: [{ requirementId }] },
					},
				],
			},
		});
	}

	it("統整提示告訴統整員擁有者提供的資訊要用需求編號當來源", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("{ requirementId: 需求編號 }");
	});

	it("來源指向需求清單裡存在的需求時回傳行程", async () => {
		const { run } = runtime({ integrate: [withRequirementSource("kid-nap")] });

		const result = expectStatus(await run(), "ready");

		expect(result.itinerary.practicalInfo[0]?.provenance.sources).toEqual([
			{ requirementId: "kid-nap" },
		]);
	});

	it("來源指向不存在的需求時統整不通過，提示帶著找不到的需求編號，修正後通過", async () => {
		const { run, calls } = runtime({
			integrate: [
				withRequirementSource("no-such-requirement"),
				withRequirementSource("kid-nap"),
			],
		});

		expectStatus(await run(), "ready");

		const second = calls.filter((call) => call.role === "integrate")[1];
		expect(second?.prompt).toContain(
			"找不到需求「no-such-requirement」（practicalInfo.0.provenance.sources.0.requirementId）",
		);
		expect(count(calls, "research")).toBe(3);
	});

	it("兩次都指向不存在的需求時請擁有者決定", async () => {
		const { run } = runtime({
			integrate: [withRequirementSource("no-such-requirement")],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved).toEqual([
			{
				itemId: "*",
				problem:
					"找不到需求「no-such-requirement」（practicalInfo.0.provenance.sources.0.requirementId）",
			},
		]);
	});
});

describe("預算摘要", () => {
	const overBudget = { high: money(70000) };

	it("估計上限沒超過預算時回傳行程，預算摘要原樣保留", async () => {
		const { run, calls } = runtime();

		const result = expectStatus(await run(), "ready");

		expect(result.itinerary.budgetSummary).toEqual(itinerary.budgetSummary);
		expect(count(calls, "integrate")).toBe(1);
	});

	it("估計上限剛好等於預算時不算超支", async () => {
		const { run } = runtime({
			integrate: [withBudgetSummary({ high: money(60000) })],
		});

		expectStatus(await run(), "ready");
	});

	it("超預算但有超支理由時仍是 ready，理由留在行程裡", async () => {
		const reason = "旺季住宿漲價";
		const { run, calls } = runtime({
			integrate: [withBudgetSummary({ ...overBudget, overrunReason: reason })],
		});

		const result = expectStatus(await run(), "ready");

		expect(result.itinerary.budgetSummary?.overrunReason).toBe(reason);
		expect(result.itinerary.budgetSummary?.high).toEqual(money(70000));
		expect(count(calls, "integrate")).toBe(1);
	});

	it("超預算又沒有理由時統整不通過，下一次統整的提示帶著超支金額，不重查研究項目", async () => {
		const { run, calls } = runtime({
			integrate: [
				withBudgetSummary(overBudget),
				withBudgetSummary({ ...overBudget, overrunReason: "旺季住宿漲價" }),
			],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(count(calls, "research")).toBe(3);
		const second = calls.filter((call) => call.role === "integrate")[1];
		expect(second?.prompt).toContain("上次統整未解決的問題");
		expect(second?.prompt).toContain(
			"估計花費上限 70000 TWD 超過預算 60000 TWD，要在 budgetSummary.overrunReason 說明理由或調降行程",
		);
		expect(result.itinerary.budgetSummary?.overrunReason).toBe("旺季住宿漲價");
	});

	it("上限沒超過預算卻填了超支理由時視為統整問題，避免網站顯示不存在的超支", async () => {
		const { run } = runtime({
			integrate: [withBudgetSummary({ overrunReason: "旺季住宿漲價" })],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved).toEqual([
			{
				itemId: "*",
				problem:
					"估計花費上限 40000 TWD 沒有超過預算 60000 TWD，不要填 budgetSummary.overrunReason",
			},
		]);
	});

	it("統整兩次都超預算又沒理由時，請擁有者決定，未解決問題列出超支", async () => {
		const { run } = runtime({ integrate: [withBudgetSummary(overBudget)] });

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved).toEqual([
			{
				itemId: "*",
				problem:
					"估計花費上限 70000 TWD 超過預算 60000 TWD，要在 budgetSummary.overrunReason 說明理由或調降行程",
			},
		]);
	});

	it("統整結果沒有預算摘要時視為統整問題，不是格式錯誤", async () => {
		const { budgetSummary: _omit, ...withoutSummary } = itinerary;
		const { run, calls } = runtime({
			integrate: [integration({ itinerary: withoutSummary }), integration()],
		});

		const result = expectStatus(await run(), "ready");

		expect(count(calls, "integrate")).toBe(2);
		expect(result.stats.wastedAgents).toBe(1);
		const second = calls.filter((call) => call.role === "integrate")[1];
		expect(second?.prompt).toContain("行程缺少 budgetSummary");
	});

	it("上限的本國幣別和預算幣別不同時視為統整問題", async () => {
		const { run } = runtime({
			integrate: [
				withBudgetSummary({
					low: money(1000, "USD"),
					high: money(1500, "USD"),
				}),
			],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved.map((u) => u.problem)).toEqual([
			"預算摘要的本國幣別是 USD，與預算幣別 TWD 不同",
		]);
	});

	it("上限低於行程逐筆金額（時間軸與交通）的加總時視為統整問題，不同幣別的項目另外回報成問題、不算進加總", async () => {
		const provenance: Itinerary["practicalInfo"][number]["provenance"] = {
			status: "inferred",
			sources: [],
		};
		const days: Itinerary["days"] = [
			{
				date: "2027-03-28",
				timeline: [
					{
						id: "d1-zoo",
						start: "09:00",
						kind: "sight",
						title: "動物園",
						cost: money(20000),
						getThere: {
							mode: "train",
							summary: "電車",
							durationMinutes: 20,
							cost: money(15000),
						},
						provenance,
					},
					{
						id: "d1-lunch",
						start: "12:00",
						kind: "meal",
						title: "午餐",
						cost: money(10000, "USD"),
						provenance,
					},
				],
			},
		];
		const { run } = runtime({
			integrate: [withBudgetSummary({ high: money(34999) }, days)],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved.map((u) => u.problem)).toContain(
			"估計花費上限 34999 TWD 低於行程逐筆金額加總 35000 TWD",
		);
	});

	it("住宿與機票的金額不算進逐筆加總，因為預算通常不含這兩項", async () => {
		const provenance: Itinerary["practicalInfo"][number]["provenance"] = {
			status: "inferred",
			sources: [],
		};
		const days: Itinerary["days"] = [
			{
				date: "2027-03-28",
				timeline: [
					{
						id: "d1-flight",
						start: "07:00",
						kind: "sight",
						title: "抵達",
						getThere: {
							mode: "flight",
							summary: "班機",
							durationMinutes: 180,
							cost: money(40000),
						},
						provenance,
					},
					{
						id: "d1-hotel",
						start: "15:00",
						kind: "lodging",
						title: "飯店",
						cost: money(50000),
						provenance,
					},
					{
						id: "d1-zoo",
						start: "09:00",
						kind: "sight",
						title: "動物園",
						cost: money(1000),
						getThere: {
							mode: "train",
							summary: "電車",
							durationMinutes: 20,
							cost: money(500),
						},
						provenance,
					},
				],
			},
		];
		const { run } = runtime({
			integrate: [
				withBudgetSummary({ low: money(1200), high: money(1500) }, days),
			],
		});

		expectStatus(await run(), "ready");
	});

	it("逐筆金額的本國幣別不是預算幣別時回報成統整問題，不默默跳過", async () => {
		const days: Itinerary["days"] = [
			{
				date: "2027-03-28",
				timeline: [
					{
						id: "d1-lunch",
						start: "12:00",
						kind: "meal",
						title: "午餐",
						cost: money(10000, "USD"),
						provenance: { status: "inferred", sources: [] },
					},
				],
			},
		];
		const { run } = runtime({
			integrate: [withBudgetSummary({}, days)],
		});

		const result = expectStatus(await run(), "needs-owner-decision");

		expect(result.unresolved).toEqual([
			{
				itemId: "*",
				problem:
					"逐筆金額 d1-lunch 的本國幣別是 USD，不是預算幣別 TWD，無法與預算比對",
			},
		]);
	});

	it("上限等於逐筆金額加總時通過", async () => {
		const days: Itinerary["days"] = [
			{
				date: "2027-03-28",
				timeline: [
					{
						id: "d1-zoo",
						start: "09:00",
						kind: "sight",
						title: "動物園",
						cost: money(30000),
						provenance: { status: "inferred", sources: [] },
					},
				],
			},
		];
		const { run } = runtime({
			integrate: [withBudgetSummary({ high: money(30000) }, days)],
		});

		expectStatus(await run(), "ready");
	});

	it("統整員提示詞要求填預算摘要、餐費估進去、超支要寫理由", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("itinerary.budgetSummary");
		expect(prompt).toContain("餐費也要估進去");
		expect(prompt).toContain("overrunReason");
	});

	it("統整員提示詞要求超支理由寫明超出多少，預算摘要範圍照 budget.covers", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain("上限減預算");
		expect(prompt).toContain("範圍照");
	});

	it("統整員提示詞要求機票與住宿金額只記在 getThere 機票或住宿項目，不記在其他項目的 cost", async () => {
		const { run, calls } = runtime();

		await run();

		const prompt = calls.find((call) => call.role === "integrate")?.prompt;
		expect(prompt).toContain(
			"機票與住宿金額只能記在 getThere（mode flight）或 kind lodging 的項目，不要記在其他項目的 cost",
		);
	});
});

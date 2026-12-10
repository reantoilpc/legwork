import { describe, expect, it } from "vitest";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import {
	caseFileProblems,
	parseReplayCase,
	type ReplayCase,
	semanticProblems,
} from "./case.js";

const pack: PackDefinition = {
	id: "travel",
	title: "旅行",
	intakeQuestions: [],
	items: [
		{ id: "sights", title: "景點", researchBrief: "找景點", rubric: "動線" },
		{
			id: "transport",
			title: "交通",
			researchBrief: "查交通",
			rubric: "走得通",
			dependsOn: ["sights"],
		},
	],
	integratorRubric: "不衝突",
	outputFormat: "itinerary",
};

const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "13:00 午睡", appliesTo: ["*"] },
		{ id: "rain-backup", text: "雨天備案", appliesTo: ["sights"] },
	],
	budget: { amount: 60000, currency: "TWD", covers: "整趟" },
};

const research: ResearchResult = {
	summary: "研究",
	entries: [
		{
			name: "開放時間",
			detail: "9:00–17:00",
			status: "verified",
			sources: [
				{
					url: "https://example.com/hours",
					retrievedAt: "2027-03-20T09:00:00+08:00",
				},
			],
		},
	],
};

const reviewCase = {
	id: "closed-backup",
	title: "歇業的雨天備案",
	source: "sandbox18 第 1 輪",
	stage: "review",
	requirements,
	itemId: "sights",
	research,
	dependencies: {},
	expectations: [
		{ kind: "outcome", expected: "rejected" },
		{ kind: "check", requirementId: "rain-backup", met: false },
		{ kind: "mentions", fields: ["fixes"], anyOf: ["歇業"] },
		{ kind: "notMentions", fields: ["suggestions"], anyOf: ["預約"] },
		{ kind: "manual", note: "讀 fixes 的措辭" },
	],
};

const passedItem = {
	itemId: "sights",
	status: "passed",
	rounds: 1,
	researchedAt: "2027-03-20T09:00:00+08:00",
	research,
	verdict: {
		pass: true,
		checks: [{ requirementId: "kid-nap", met: true, evidence: "已確認" }],
		fixes: [],
		questionsForOwner: [],
		assumptions: [],
		unobtainable: [],
		suggestions: [],
	},
	assumptions: [],
	suggestions: [],
};

const integrateCase = {
	id: "gap-on-closed",
	title: "統整要退回歇業景點",
	source: "sandbox18 統整",
	stage: "integrate",
	requirements,
	now: "2027-03-20T09:00:00+08:00",
	items: [
		passedItem,
		{ ...passedItem, itemId: "transport", research: research },
	],
	expectations: [
		{ kind: "gap", itemId: "sights", anyOf: ["歇業"] },
		{ kind: "noGap", itemId: "transport" },
		{ kind: "manual", note: "看 note" },
	],
};

function parsed(raw: unknown): ReplayCase {
	const result = parseReplayCase(raw);
	if (!result.ok) throw new Error(result.problems.join("\n"));
	return result.value;
}

describe("回歸案例契約", () => {
	it("接受審核案例與統整案例", () => {
		expect(parseReplayCase(reviewCase).ok).toBe(true);
		expect(parseReplayCase(integrateCase).ok).toBe(true);
	});

	it("沒有任何預期結果時不合格", () => {
		const result = parseReplayCase({ ...reviewCase, expectations: [] });

		expect(result.ok).toBe(false);
	});

	it("預期結果種類與階段不符時不合格", () => {
		const gapInReview = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "gap", itemId: "sights" }],
		});
		const outcomeInIntegrate = parseReplayCase({
			...integrateCase,
			expectations: [{ kind: "outcome", expected: "passed" }],
		});

		expect(gapInReview.ok).toBe(false);
		expect(outcomeInIntegrate.ok).toBe(false);
	});

	it("mentions 的 fields 只能是審核結果裡的字串陣列欄位，anyOf 至少一個字串", () => {
		const badField = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "mentions", fields: ["pass"], anyOf: ["x"] }],
		});
		const emptyAnyOf = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "mentions", fields: ["fixes"], anyOf: [] }],
		});

		expect(badField.ok).toBe(false);
		expect(emptyAnyOf.ok).toBe(false);
	});

	it("多出的欄位不合格", () => {
		expect(parseReplayCase({ ...reviewCase, extra: 1 }).ok).toBe(false);
	});

	it("不合格時指出欄位路徑", () => {
		const result = parseReplayCase({ ...reviewCase, itemId: "BAD ID" });

		expect(result).toMatchObject({ ok: false });
		expect(result.ok ? [] : result.problems.join("\n")).toContain("itemId");
	});
});

describe("回歸案例對照目前的套件", () => {
	it("合格的案例沒有問題", () => {
		expect(semanticProblems(parsed(reviewCase), pack)).toEqual([]);
		expect(semanticProblems(parsed(integrateCase), pack)).toEqual([]);
	});

	it("審核的項目不在套件裡", () => {
		const problems = semanticProblems(
			parsed({ ...reviewCase, itemId: "hotels" }),
			pack,
		);

		expect(problems.join("\n")).toContain("hotels");
	});

	it("dependencies 必須剛好是這個項目目前依賴的項目", () => {
		const missing = semanticProblems(
			parsed({ ...reviewCase, itemId: "transport" }),
			pack,
		);
		const extra = semanticProblems(
			parsed({ ...reviewCase, dependencies: { sights: research } }),
			pack,
		);

		expect(missing.join("\n")).toContain("sights");
		expect(extra.join("\n")).toContain("sights");
	});

	it("check 的需求編號要存在而且適用於這個項目", () => {
		const unknown = semanticProblems(
			parsed({
				...reviewCase,
				expectations: [{ kind: "check", requirementId: "nope", met: true }],
			}),
			pack,
		);
		const notApplicable = semanticProblems(
			parsed({
				...reviewCase,
				itemId: "transport",
				dependencies: { sights: research },
				expectations: [
					{ kind: "check", requirementId: "rain-backup", met: true },
				],
			}),
			pack,
		);

		expect(unknown.join("\n")).toContain("nope");
		expect(notApplicable.join("\n")).toContain("rain-backup");
	});

	it("統整案例的項目要剛好是套件的全部項目", () => {
		const missing = semanticProblems(
			parsed({ ...integrateCase, items: [passedItem] }),
			pack,
		);
		const unknown = semanticProblems(
			parsed({
				...integrateCase,
				items: [...integrateCase.items, { ...passedItem, itemId: "hotels" }],
			}),
			pack,
		);

		expect(missing.join("\n")).toContain("transport");
		expect(unknown.join("\n")).toContain("hotels");
	});

	it("gap 與 noGap 的項目要在套件裡，或是「*」", () => {
		const problems = semanticProblems(
			parsed({
				...integrateCase,
				expectations: [
					{ kind: "gap", itemId: "hotels" },
					{ kind: "noGap", itemId: "*" },
				],
			}),
			pack,
		);

		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("hotels");
	});
});

describe("案例檔", () => {
	it("案例 id 必須與檔名相同，並一次列出所有問題", () => {
		const problems = caseFileProblems(
			{ "closed-backup": reviewCase, other: reviewCase, broken: { id: "x" } },
			pack,
		);

		expect(problems.some((p) => p.startsWith("other："))).toBe(true);
		expect(problems.some((p) => p.startsWith("broken："))).toBe(true);
		expect(problems.some((p) => p.startsWith("closed-backup："))).toBe(false);
	});
});

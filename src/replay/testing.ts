import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { IntegrateCase, ReviewCase } from "./case.js";

/** 回歸案例各測試共用的假資料；不放進 *.test.ts 才不會被當成測試檔。 */
export const pack: PackDefinition = {
	id: "travel",
	title: "旅行",
	intakeQuestions: [],
	items: [
		{
			id: "sights",
			title: "景點",
			researchBrief: "找景點",
			rubric: "動線合理 RUBRIC-SIGHTS",
		},
		{
			id: "transport",
			title: "交通",
			researchBrief: "查交通",
			rubric: "走得通 RUBRIC-TRANSPORT",
			dependsOn: ["sights"],
		},
	],
	integratorRubric: "不衝突 RUBRIC-INTEGRATOR",
	outputFormat: "itinerary",
};

export const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "13:00 午睡", appliesTo: ["*"] },
		{ id: "rain-backup", text: "雨天備案", appliesTo: ["sights"] },
	],
	budget: { amount: 60000, currency: "TWD", covers: "整趟" },
};

export const research: ResearchResult = {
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

export function verdict(overrides: Partial<ReviewVerdict> = {}): ReviewVerdict {
	return {
		pass: true,
		checks: [
			{ requirementId: "kid-nap", met: true, evidence: "已確認" },
			{ requirementId: "rain-backup", met: true, evidence: "已確認" },
		],
		fixes: [],
		questionsForOwner: [],
		assumptions: [],
		unobtainable: [],
		suggestions: [],
		...overrides,
	};
}

export const reviewCase: ReviewCase = {
	id: "closed-backup",
	title: "歇業的雨天備案",
	source: "sandbox18 第 1 輪",
	stage: "review",
	requirements,
	itemId: "sights",
	research,
	dependencies: {},
	expectations: [{ kind: "outcome", expected: "rejected" }],
};

export const integrateCase: IntegrateCase = {
	id: "gap-on-closed",
	title: "統整要退回歇業景點",
	source: "sandbox18 統整",
	stage: "integrate",
	requirements,
	now: "2027-03-20T09:00:00+08:00",
	items: ["sights", "transport"].map((itemId) => ({
		itemId,
		status: "passed" as const,
		rounds: 1,
		researchedAt: "2027-03-20T09:00:00+08:00",
		research,
		verdict: verdict(),
		assumptions: [],
		suggestions: [],
	})),
	expectations: [{ kind: "noGap", itemId: "sights" }],
};

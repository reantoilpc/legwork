import * as z from "zod";
import { Assumption, ReviewAssumption } from "../contracts/assumption.js";
import { Id, NonEmptyText, Timestamp } from "../contracts/common.js";
import { formatIssue, toContractIssues } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import {
	type Requirement,
	RequirementList,
	ResearchItemRef,
} from "../contracts/requirements.js";
import { ResearchResult } from "../contracts/research.js";
import { ReviewVerdict } from "../contracts/verdict.js";
import { findItem, type ResearchItem } from "../engine/pack-items.js";
import type { PlanInput } from "../engine/plan.js";
import type { PassedItem } from "../engine/research-review.js";
import { applicableRequirements } from "../engine/research-review.js";

/** 審核結果裡可以用 mentions／notMentions 比對的字串陣列欄位。 */
export const verdictTextFields = [
	"fixes",
	"questionsForOwner",
	"assumptions",
	"suggestions",
] as const;

const Manual = z.strictObject({
	kind: z.literal("manual"),
	note: NonEmptyText,
});
const AnyOf = z.array(NonEmptyText).min(1);
const Fields = z.array(z.enum(verdictTextFields)).min(1);

const ReviewExpectation = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("outcome"),
		expected: z.enum(["passed", "rejected"]),
	}),
	z.strictObject({
		kind: z.literal("check"),
		requirementId: Id,
		met: z.boolean(),
	}),
	z.strictObject({ kind: z.literal("mentions"), fields: Fields, anyOf: AnyOf }),
	z.strictObject({
		kind: z.literal("notMentions"),
		fields: Fields,
		anyOf: AnyOf,
	}),
	Manual,
]);

const IntegrateExpectation = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("gap"),
		itemId: ResearchItemRef,
		anyOf: AnyOf.optional(),
	}),
	z.strictObject({ kind: z.literal("noGap"), itemId: ResearchItemRef }),
	Manual,
]);

/** 與規劃結果 `items` 裡通過的項目同形，research 與 verdict 直接以契約驗證。 */
const PassedItemCase = z.strictObject({
	itemId: Id,
	status: z.literal("passed"),
	rounds: z.number().int().positive(),
	researchedAt: Timestamp,
	research: ResearchResult,
	verdict: ReviewVerdict,
	assumptions: z.array(ReviewAssumption),
	suggestions: z.array(Assumption),
} satisfies Record<keyof PassedItem, z.ZodType>);

const common = {
	id: Id,
	title: NonEmptyText,
	/** 案例來自哪一次實跑或哪個 issue，給之後的人追溯。 */
	source: NonEmptyText,
	requirements: RequirementList,
};

export const ReplayCase = z.discriminatedUnion("stage", [
	z.strictObject({
		...common,
		stage: z.literal("review"),
		itemId: Id,
		research: ResearchResult,
		/** 被審項目依賴的項目已通過審核的研究結果，鍵為依賴項目 id。 */
		dependencies: z.record(Id, ResearchResult),
		expectations: z.array(ReviewExpectation).min(1),
	}),
	z.strictObject({
		...common,
		stage: z.literal("integrate"),
		now: Timestamp,
		items: z.array(PassedItemCase).min(1),
		expectations: z.array(IntegrateExpectation).min(1),
	}),
]);

export type ReplayCase = z.infer<typeof ReplayCase>;
export type ReviewCase = Extract<ReplayCase, { stage: "review" }>;
export type IntegrateCase = Extract<ReplayCase, { stage: "integrate" }>;
export type ReviewExpectation = z.infer<typeof ReviewExpectation>;
export type IntegrateExpectation = z.infer<typeof IntegrateExpectation>;
export type Expectation = ReviewExpectation | IntegrateExpectation;

export type ParsedCase =
	| { ok: true; value: ReplayCase }
	| { ok: false; problems: string[] };

export function parseReplayCase(raw: unknown): ParsedCase {
	const result = ReplayCase.safeParse(raw);
	if (result.success) return { ok: true, value: result.data };
	return {
		ok: false,
		problems: result.error.issues.flatMap(toContractIssues).map(formatIssue),
	};
}

/** manual 預期結果的備註；程式不判定，只在輸出裡列出，要人對照 agent 的原始輸出判斷。 */
export function manualNotes(expectations: Expectation[]): string[] {
	return expectations.flatMap((expectation) =>
		expectation.kind === "manual" ? [expectation.note] : [],
	);
}

/** 通過 semanticProblems 之後取審核項目與適用的需求；項目不在套件裡是違反前置檢查，直接丟錯。 */
export function reviewTarget(
	reviewCase: ReviewCase,
	pack: PackDefinition,
): { item: ResearchItem; requirements: Requirement[] } {
	const item = findItem(pack, reviewCase.itemId);
	if (!item) throw new Error(`套件裡沒有研究項目「${reviewCase.itemId}」`);
	return {
		item,
		requirements: applicableRequirements(reviewCase.requirements, item),
	};
}

/** 統整案例送進引擎的輸入；提示詞與判定共用，兩邊才會看到同一份。 */
export function integrationInput(
	integrateCase: IntegrateCase,
	pack: PackDefinition,
): PlanInput {
	return {
		requirements: integrateCase.requirements,
		pack,
		now: integrateCase.now,
	};
}

/** 案例對照目前的套件：項目、依賴與需求編號都要對得上，套件改了案例沒跟上時在這裡被發現。 */
export function semanticProblems(
	replayCase: ReplayCase,
	pack: PackDefinition,
): string[] {
	if (replayCase.stage === "review") return reviewProblems(replayCase, pack);
	return integrateProblems(replayCase, pack);
}

function reviewProblems(
	reviewCase: ReviewCase,
	pack: PackDefinition,
): string[] {
	const item = findItem(pack, reviewCase.itemId);
	if (!item) return [`itemId：套件裡沒有研究項目「${reviewCase.itemId}」`];
	const problems: string[] = [];
	const expected = item.dependsOn ?? [];
	const given = Object.keys(reviewCase.dependencies);
	for (const id of expected.filter((id) => !given.includes(id))) {
		problems.push(`dependencies：缺少「${item.id}」目前依賴的項目「${id}」`);
	}
	for (const id of given.filter((id) => !expected.includes(id))) {
		problems.push(`dependencies：「${id}」不是「${item.id}」目前依賴的項目`);
	}
	const applicable = new Set(
		applicableRequirements(reviewCase.requirements, item).map(({ id }) => id),
	);
	if (applicable.size === 0) {
		problems.push(`requirements：沒有適用於「${item.id}」的需求`);
	}
	const known = new Set(
		reviewCase.requirements.requirements.map(({ id }) => id),
	);
	reviewCase.expectations.forEach((expectation, index) => {
		if (expectation.kind !== "check") return;
		const id = expectation.requirementId;
		const path = `expectations.${index}.requirementId`;
		if (!known.has(id)) {
			problems.push(`${path}：需求清單裡沒有「${id}」`);
		} else if (!applicable.has(id)) {
			problems.push(`${path}：需求「${id}」不適用於「${item.id}」`);
		}
	});
	return problems;
}

function integrateProblems(
	integrateCase: IntegrateCase,
	pack: PackDefinition,
): string[] {
	const problems: string[] = [];
	const given = integrateCase.items.map(({ itemId }) => itemId);
	for (const item of pack.items.filter(({ id }) => !given.includes(id))) {
		problems.push(`items：缺少套件的研究項目「${item.id}」`);
	}
	for (const id of given.filter((id) => !findItem(pack, id))) {
		problems.push(`items：套件裡沒有研究項目「${id}」`);
	}
	integrateCase.expectations.forEach((expectation, index) => {
		if (expectation.kind === "manual") return;
		const { itemId } = expectation;
		if (!findItem(pack, itemId)) {
			problems.push(
				`expectations.${index}.itemId：套件裡沒有研究項目「${itemId}」`,
			);
		}
	});
	return problems;
}

export type CheckedCases =
	| { ok: true; cases: Record<string, ReplayCase> }
	| { ok: false; problems: string[] };

/** 檔名（不含 .json）對案例；一次列出所有案例的所有問題，每行以案例名稱開頭。 */
export function checkCaseFiles(
	files: Record<string, unknown>,
	pack: PackDefinition,
): CheckedCases {
	const cases: Record<string, ReplayCase> = {};
	const problems = Object.entries(files).flatMap(([name, raw]) => {
		const parsed = parseReplayCase(raw);
		if (!parsed.ok) return parsed.problems.map((p) => `${name}：${p}`);
		cases[name] = parsed.value;
		const caseProblems = [
			...(parsed.value.id === name
				? []
				: [`id：「${parsed.value.id}」必須與檔名「${name}」相同`]),
			...semanticProblems(parsed.value, pack),
		];
		return caseProblems.map((p) => `${name}：${p}`);
	});
	return problems.length > 0 ? { ok: false, problems } : { ok: true, cases };
}

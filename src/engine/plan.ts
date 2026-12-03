import type { PlanAssumption } from "../contracts/assumption.js";
import { toWorkflowSchema, validate } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { Itinerary } from "../contracts/itinerary.js";
import type { Requirement } from "../contracts/requirements.js";
import {
	AgentLimitReached,
	defaultLimits,
	type ItemOutcome,
	type Limits,
	type PassedItem,
	type ResearchReviewInput,
	type ResearchReviewResult,
	ResearchSession,
	type ResearchTarget,
	resolveLimits,
	resolvePositiveLimit,
	type WorkflowRuntime,
} from "./research-review.js";
import { assertValidRevision, planRevision, type Revision } from "./revise.js";
import { type PlanStats, planStats } from "./stats.js";

export interface PlanLimits extends Limits {
	/** 全部項目通過後最多統整幾次（含第一次）。 */
	maxIntegrationPasses: number;
}

export const defaultPlanLimits: PlanLimits = {
	...defaultLimits,
	maxIntegrationPasses: 2,
};

export interface PlanInput extends Omit<ResearchReviewInput, "limits"> {
	limits?: Partial<PlanLimits>;
	revise?: Revision;
}

/** 統整後仍未解決的問題；itemId 為「*」表示無法歸屬單一研究項目。 */
export interface UnresolvedProblem {
	itemId: string;
	problem: string;
}

/** 每一種結果都附上由引擎計數的統計。 */
export type PlanResult = PlanOutcome & { stats: PlanStats };

type PlanOutcome =
	| {
			status: "ready";
			agentsUsed: number;
			itinerary: Itinerary;
			items: PassedItem[];
			assumptions: PlanAssumption[];
	  }
	/** 研究審核沒有全部通過，或統整後重查的項目卡住、撞到上限時，回這兩種，形狀與研究審核相同。 */
	| Exclude<ResearchReviewResult, { status: "all-passed" }>
	| {
			status: "needs-owner-decision";
			agentsUsed: number;
			items: PassedItem[];
			/** 最後一次統整的未解決問題。 */
			unresolved: UnresolvedProblem[];
			/** 最後一次統整的結果；那一次沒回傳合格結果時為 null。 */
			lastIntegration: IntegrationResult | null;
	  };

const invalidIntegrationProblem = "統整員沒有回傳符合格式的統整結果";

export async function runPlan(
	runtime: WorkflowRuntime,
	input: PlanInput,
): Promise<PlanResult> {
	const limits = resolvePlanLimits(input.limits);
	if (input.revise) assertValidRevision(input.pack, input.revise);
	const revision =
		input.revise && planRevision(input.pack, input.requirements, input.revise);
	// 更正需求要進到需求清單，重跑的審核與之後的統整涵蓋檢查才會看到
	const correctedInput = revision
		? { ...input, requirements: revision.requirements }
		: input;
	const session = new ResearchSession(runtime, correctedInput, limits);
	let integrations = 0;
	const withStats = (
		outcome: PlanOutcome,
		itinerary: Itinerary | null = null,
	): PlanResult => ({
		...outcome,
		stats: planStats({
			agents: session.agentsUsed,
			integrations,
			items: outcome.items,
			roundsOf: (itemId) => session.roundsOf(itemId),
			itinerary,
		}),
	});
	const researched = session.summarize(
		revision
			? revision.merge(await session.research(revision.targets))
			: await session.research(session.allItems()),
	);
	if (researched.status !== "all-passed") return withStats(researched);

	let items = researched.items;
	let unresolved: UnresolvedProblem[] = [];
	let lastIntegration: IntegrationResult | null = null;
	for (let pass = 1; pass <= limits.maxIntegrationPasses; pass++) {
		let output: unknown;
		try {
			const reply = session.callAgent(
				integrationPrompt(correctedInput, items, unresolved),
				{
					label: `統整：第 ${pass} 次`,
					phase: "Integrate",
					schema: toWorkflowSchema("integration"),
					effort: "high",
				},
			);
			integrations++;
			output = await reply;
		} catch (error) {
			if (!(error instanceof AgentLimitReached)) throw error;
			return withStats(session.limitReached(items));
		}
		const integrated = validate("integration", output);
		if (!integrated.ok) {
			lastIntegration = null;
			unresolved = [{ itemId: "*", problem: invalidIntegrationProblem }];
			continue;
		}
		lastIntegration = integrated.value;
		const review = reviewIntegration(correctedInput, items, lastIntegration);
		if (review.unresolved.length === 0) {
			runtime.log(`第 ${pass} 次統整完成`);
			return withStats(
				{
					status: "ready",
					agentsUsed: session.agentsUsed,
					itinerary: lastIntegration.itinerary,
					items,
					assumptions: review.assumptions,
				},
				lastIntegration.itinerary,
			);
		}
		unresolved = review.unresolved;
		// 重查後已沒有統整機會驗證，與其多花 agent 不如直接交給擁有者
		if (pass === limits.maxIntegrationPasses) continue;
		// 沒有能退回的項目時不重查，下一次統整會帶著未解決的問題請統整員指定項目
		if (review.retries.size === 0) continue;
		runtime.log(
			`第 ${pass} 次統整有缺漏，退回：${[...review.retries.keys()].join("、")}`,
		);
		const rerun = await session.research(
			retryTargets(correctedInput, items, review.retries),
		);
		const merged = items.map(
			(passed): ItemOutcome =>
				rerun.find((outcome) => outcome.itemId === passed.itemId) ?? passed,
		);
		const summary = session.summarize(merged);
		if (summary.status !== "all-passed") return withStats(summary);
		items = summary.items;
	}
	runtime.log(`統整 ${limits.maxIntegrationPasses} 次仍有缺漏，請擁有者決定`);
	return withStats({
		status: "needs-owner-decision",
		agentsUsed: session.agentsUsed,
		items,
		unresolved,
		lastIntegration,
	});
}

function resolvePlanLimits(given: Partial<PlanLimits> = {}): PlanLimits {
	return {
		...resolveLimits(given),
		maxIntegrationPasses: resolvePositiveLimit(
			"maxIntegrationPasses",
			given.maxIntegrationPasses,
			defaultPlanLimits.maxIntegrationPasses,
		),
	};
}

interface IntegrationReview {
	unresolved: UnresolvedProblem[];
	assumptions: PlanAssumption[];
	/** 可退回的項目與各自要修正的問題。 */
	retries: Map<string, string[]>;
}

/** 是否涵蓋全部需求由程式拿需求清單逐條比對，不看統整員有沒有列出缺漏。 */
function reviewIntegration(
	input: PlanInput,
	items: PassedItem[],
	result: IntegrationResult,
): IntegrationReview {
	const attribution = attributeAssumptions(input, items, result);
	const covered = new Set(result.coveredRequirementIds);
	const uncovered = input.requirements.requirements.filter(
		(requirement) => !covered.has(requirement.id),
	);
	const unresolved = [
		...result.gaps.map(({ itemId, problem }) => ({ itemId, problem })),
		...uncovered.flatMap((requirement) =>
			requirement.appliesTo.map((itemId) => ({
				itemId,
				problem: uncoveredProblem(requirement),
			})),
		),
		...attribution.problems.map((problem) => ({ itemId: "*", problem })),
	];

	const known = new Set(input.pack.items.map((item) => item.id));
	const retries = new Map<string, string[]>();
	const retry = (itemId: string, problem: string) => {
		if (!known.has(itemId)) return;
		const problems = retries.get(itemId) ?? [];
		if (!problems.includes(problem)) problems.push(problem);
		retries.set(itemId, problems);
	};
	for (const gap of result.gaps) retry(gap.itemId, gap.problem);
	for (const requirement of uncovered) {
		// 適用全部項目的需求不知道該由誰補，只能退回統整員指定的項目
		const owners = requirement.appliesTo.includes("*")
			? result.gaps
					.filter((gap) => gap.requirementId === requirement.id)
					.map((gap) => gap.itemId)
			: requirement.appliesTo;
		for (const itemId of owners) retry(itemId, uncoveredProblem(requirement));
	}
	return { unresolved, assumptions: attribution.assumptions, retries };
}

/**
 * 每條審核假設都要有歸屬：被統整員合併進行程的，affects 是來源項目；沒被合併的原文單獨列出，不丟掉。
 * 歸屬有錯時無法判斷修正假設該重跑哪些項目，所以當成統整問題。
 */
function attributeAssumptions(
	input: PlanInput,
	items: PassedItem[],
	result: IntegrationResult,
): { assumptions: PlanAssumption[]; problems: string[] } {
	const reviewed = new Map(
		items.flatMap(({ itemId, assumptions }) =>
			assumptions.map(({ id }) => [id, itemId] as const),
		),
	);
	const merged = result.itinerary.assumptions ?? [];
	const mergedIds = new Set(merged.map(({ id }) => id));
	const problems: string[] = [];
	for (const { assumptionId, from } of result.assumptionSources) {
		if (!mergedIds.has(assumptionId)) {
			problems.push(
				`assumptionSources 引用了行程中沒有的假設「${assumptionId}」`,
			);
		}
		for (const id of from) {
			if (!reviewed.has(id)) {
				problems.push(
					`假設「${assumptionId}」的來源「${id}」不是任何審核假設的編號`,
				);
			}
		}
	}

	const attributed = new Set<string>();
	const fromMerged = merged.map(({ id, text }): PlanAssumption => {
		const from = result.assumptionSources
			.filter((source) => source.assumptionId === id)
			.flatMap((source) => source.from)
			.filter((reviewId) => reviewed.has(reviewId));
		if (from.length === 0) {
			problems.push(
				`行程假設「${id}」沒有在 assumptionSources 列出來自哪些審核假設`,
			);
		}
		for (const reviewId of from) attributed.add(reviewId);
		const sourceItems = new Set(from.map((reviewId) => reviewed.get(reviewId)));
		return {
			id,
			text,
			affects: input.pack.items
				.map((item) => item.id)
				.filter((itemId) => sourceItems.has(itemId)),
		};
	});
	const unattributed = items.flatMap(({ itemId, assumptions }) =>
		assumptions
			.filter(({ id }) => !attributed.has(id))
			.map(({ id, text }): PlanAssumption => ({ id, text, affects: [itemId] })),
	);
	for (const { id } of unattributed) {
		if (mergedIds.has(id)) {
			problems.push(
				`行程假設「${id}」與未歸屬的審核假設編號相同，請改用其他 id`,
			);
		}
	}
	return { assumptions: [...fromMerged, ...unattributed], problems };
}

function uncoveredProblem(requirement: Requirement): string {
	return `需求 [${requirement.id}] 沒有被行程涵蓋：${requirement.text}`;
}

function retryTargets(
	input: PlanInput,
	items: PassedItem[],
	retries: Map<string, string[]>,
): ResearchTarget[] {
	return input.pack.items.flatMap((item) => {
		const problems = retries.get(item.id);
		const passed = items.find((outcome) => outcome.itemId === item.id);
		if (!problems || !passed) return [];
		return [{ item, problems, prior: passed.research }];
	});
}

function integrationPrompt(
	input: PlanInput,
	items: PassedItem[],
	unresolved: UnresolvedProblem[],
): string {
	const requirementLines = input.requirements.requirements
		.map((r) => `- [${r.id}] ${r.text}（適用：${r.appliesTo.join("、")}）`)
		.join("\n");
	const research = items.map(({ itemId, research }) => ({ itemId, research }));
	const assumptionLines = items
		.flatMap(({ assumptions }) => assumptions)
		.map(({ id, text }) => `- [${id}] ${text}`)
		.join("\n");
	return [
		"你是審核員二號，把各研究項目通過審核的研究結果統整成一份行程。",
		`現在時間：${input.now}。`,
		`需求清單：\n${requirementLines}`,
		`預算：${input.requirements.budget.amount} ${input.requirements.budget.currency}（${input.requirements.budget.covers}）`,
		`統整標準：\n${input.pack.integratorRubric}`,
		`研究結果：\n${JSON.stringify(research)}`,
		assumptionLines
			? [
					`審核員先照假設通過的事（方括號內是審核假設編號）：\n${assumptionLines}`,
					"同義的假設合併成 itinerary.assumptions 的一條（自訂 id，不可與審核假設編號相同），並在 assumptionSources 列出它來自哪些審核假設編號；每條行程假設都要列來源。",
					"依賴假設的段落在 provenance 填 assumptionIds、status 標 unconfirmed，note 說明待確認什麼。",
				].join("\n")
			: "",
		unresolved.length > 0
			? `上次統整未解決的問題：\n${unresolved.map((u) => `- （${u.itemId}）${u.problem}`).join("\n")}`
			: "",
		[
			"coveredRequirementIds 只列行程確實滿足的需求。",
			"研究內容不足以解決的缺漏寫進 gaps，itemId 填該由哪個研究項目重查；無法歸屬單一項目時填「*」。",
			"適用全部項目（*）的需求沒被滿足時，請在 gaps 指定一個研究項目負責，並在 requirementId 填該需求 id。",
		].join("\n"),
	]
		.filter(Boolean)
		.join("\n\n");
}

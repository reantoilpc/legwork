import { toWorkflowSchema, validate } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { Itinerary } from "../contracts/itinerary.js";
import type { RequirementList } from "../contracts/requirements.js";
import {
	AgentBudget,
	AgentLimitReached,
	assertEveryItemHasRequirements,
	defaultLimits,
	type ItemOutcome,
	type Limits,
	type PassedItem,
	type ResearchReviewInput,
	type ResearchReviewResult,
	type ResearchTarget,
	researchItems,
	resolveLimits,
	resolvePositiveLimit,
	summarizeOutcomes,
	type WorkflowRuntime,
} from "./research-review.js";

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
}

/** 統整後仍未解決的問題；itemId 為「*」表示無法歸屬單一研究項目。 */
export interface UnresolvedProblem {
	itemId: string;
	problem: string;
}

export type PlanResult =
	| {
			status: "ready";
			agentsUsed: number;
			itinerary: Itinerary;
			items: PassedItem[];
	  }
	/** 統整後重查的項目卡住或撞到上限時，也回這兩種，形狀與研究審核相同。 */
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

type Requirement = RequirementList["requirements"][number];

const invalidIntegrationProblem = "統整員沒有回傳符合格式的統整結果";

export async function runPlan(
	runtime: WorkflowRuntime,
	input: PlanInput,
): Promise<PlanResult> {
	const limits = resolvePlanLimits(input.limits);
	assertEveryItemHasRequirements(input);
	const budget = new AgentBudget(runtime, limits.maxAgents);
	const researched = summarizeOutcomes(
		runtime,
		budget,
		await researchItems(
			runtime,
			input,
			limits,
			budget,
			input.pack.items.map((item) => ({ item, problems: [], prior: null })),
		),
	);
	if (researched.status !== "all-passed") return researched;

	let items = researched.items;
	let unresolved: UnresolvedProblem[] = [];
	let lastIntegration: IntegrationResult | null = null;
	for (let pass = 1; pass <= limits.maxIntegrationPasses; pass++) {
		let output: unknown;
		try {
			output = await budget.call(integrationPrompt(input, items, unresolved), {
				label: `統整：第 ${pass} 次`,
				phase: "Integrate",
				schema: toWorkflowSchema("integration"),
				effort: "high",
			});
		} catch (error) {
			if (!(error instanceof AgentLimitReached)) throw error;
			runtime.log(`agent 數量達到上限 ${budget.max}，停止規劃`);
			return {
				status: "agent-limit-reached",
				agentsUsed: budget.used,
				items,
				stuck: [],
			};
		}
		const integrated = validate("integration", output);
		if (!integrated.ok) {
			lastIntegration = null;
			unresolved = [{ itemId: "*", problem: invalidIntegrationProblem }];
			continue;
		}
		lastIntegration = integrated.value;
		const review = reviewIntegration(input, lastIntegration);
		if (review.unresolved.length === 0) {
			runtime.log(`第 ${pass} 次統整完成`);
			return {
				status: "ready",
				agentsUsed: budget.used,
				itinerary: lastIntegration.itinerary,
				items,
			};
		}
		unresolved = review.unresolved;
		// 重查後已沒有統整機會驗證，與其多花 agent 不如直接交給擁有者
		if (pass === limits.maxIntegrationPasses || review.retries.size === 0) {
			continue;
		}
		runtime.log(
			`第 ${pass} 次統整有缺漏，退回：${[...review.retries.keys()].join("、")}`,
		);
		const rerun = await researchItems(
			runtime,
			input,
			limits,
			budget,
			retryTargets(input, items, review.retries),
		);
		const merged = items.map(
			(passed): ItemOutcome =>
				rerun.find((outcome) => outcome.itemId === passed.itemId) ?? passed,
		);
		const summary = summarizeOutcomes(runtime, budget, merged);
		if (summary.status !== "all-passed") return summary;
		items = summary.items;
	}
	runtime.log(`統整 ${limits.maxIntegrationPasses} 次仍有缺漏，請擁有者決定`);
	return {
		status: "needs-owner-decision",
		agentsUsed: budget.used,
		items,
		unresolved,
		lastIntegration,
	};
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
	/** 可退回的項目與各自要修正的問題。 */
	retries: Map<string, string[]>;
}

/** 涵蓋率由程式計算，不採信統整員自己的判斷。 */
function reviewIntegration(
	input: PlanInput,
	result: IntegrationResult,
): IntegrationReview {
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
	return { unresolved, retries };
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
	return [
		"你是審核員二號，把各研究項目通過審核的研究結果統整成一份行程。",
		`現在時間：${input.now}。`,
		`需求清單：\n${requirementLines}`,
		`預算：${input.requirements.budget.amount} ${input.requirements.budget.currency}（${input.requirements.budget.covers}）`,
		`統整標準：\n${input.pack.integratorRubric}`,
		`研究結果：\n${JSON.stringify(research)}`,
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

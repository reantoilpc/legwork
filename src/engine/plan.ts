import type { PlanAssumption } from "../contracts/assumption.js";
import {
	type ContractIssue,
	formatIssue,
	formatIssueList,
	toWorkflowSchema,
	type ValidationResult,
	validate,
} from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import { forEachProvenance, type Itinerary } from "../contracts/itinerary.js";
import type {
	Requirement,
	RequirementList,
} from "../contracts/requirements.js";
import { planRerun, type RerunPlan } from "./rerun.js";
import {
	AgentLimitReached,
	constraintKinds,
	defaultLimits,
	type Limits,
	type PassedItem,
	type ResearchOutcome,
	type ResearchReviewInput,
	ResearchSession,
	type ResearchTarget,
	resolveLimits,
	resolvePositiveLimit,
	type WorkflowRuntime,
} from "./research-review.js";
import {
	assertValidResume,
	planResume,
	type Resume,
	type ResumeReport,
} from "./resume.js";
import { assertValidRevision, planRevision, type Revision } from "./revise.js";
import { roles } from "./roles.js";
import type { Dispatch, PlanStats } from "./stats.js";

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
	resume?: Resume;
}

/** 統整後仍未解決的問題；itemId 為「*」表示無法歸屬單一研究項目。 */
export interface UnresolvedProblem {
	itemId: string;
	problem: string;
}

/**
 * agent 數只在 stats；每一種結果都附上由引擎計數的統計。只有接續時才有 resume。
 * requirements 是這次規劃實際用的需求清單（含更正需求），存檔後接續規劃時要用。
 */
export type PlanResult = PlanOutcome & {
	stats: PlanStats;
	requirements: RequirementList;
	resume?: ResumeReport;
};

/** 接續要的是 ready 以外的結果，修正假設要的是 ready 結果，兩者不會同時成立。 */
export const resumeWithRevisionMessage =
	"resume 不能與 revise 同時使用：先接續卡住的規劃，拿到 ready 結果後再修正假設";

type PlanOutcome =
	| {
			status: "ready";
			itinerary: Itinerary;
			items: PassedItem[];
			assumptions: PlanAssumption[];
	  }
	/** 研究審核沒有全部通過，或統整後重查的項目卡住、撞到上限時，回這兩種，形狀與研究審核相同。 */
	| Exclude<ResearchOutcome, { status: "all-passed" }>
	| {
			status: "needs-owner-decision";
			items: PassedItem[];
			/** 最後一次統整的未解決問題。 */
			unresolved: UnresolvedProblem[];
			/** 最後一次統整的結果；那一次沒回傳合格結果時為 null。 */
			lastIntegration: IntegrationResult | null;
	  };

export async function runPlan(
	runtime: WorkflowRuntime,
	input: PlanInput,
): Promise<PlanResult> {
	const limits = resolvePlanLimits(input.limits);
	if (input.resume && input.revise) throw new Error(resumeWithRevisionMessage);
	if (input.resume) assertValidResume(input.pack, input.now, input.resume);
	if (input.revise) assertValidRevision(input.pack, input.revise);
	const revision =
		input.revise && planRevision(input.pack, input.requirements, input.revise);
	// 更正需求要進到需求清單，重跑的審核與之後的統整涵蓋檢查才會看到
	const correctedInput = revision
		? { ...input, requirements: revision.requirements }
		: input;
	const resumed =
		input.resume &&
		planResume(input.pack, input.requirements, input.resume, input.now);
	const rerunPlan = revision ?? resumed?.plan;
	const session = new ResearchSession(runtime, correctedInput, limits);
	const withStats = (
		outcome: PlanOutcome,
		itinerary: Itinerary | null = null,
	): PlanResult => ({
		...outcome,
		stats: session.ledger.stats(outcome.items, itinerary),
		requirements: correctedInput.requirements,
		...(resumed && { resume: resumed.report }),
	});
	const researched = session.summarize(await researchAll());
	async function researchAll() {
		if (!rerunPlan) return session.research(session.allItems());
		const merged = rerunPlan.merge(
			await session.research(rerunPlan.targets, rerunPlan.previous),
		);
		session.ledger.markReused(merged.reused);
		return merged.items;
	}
	if (researched.status !== "all-passed") return withStats(researched);

	let items = researched.items;
	let unresolved: UnresolvedProblem[] = [];
	let lastIntegration: IntegrationResult | null = null;
	for (let pass = 1; pass <= limits.maxIntegrationPasses; pass++) {
		const integration: Dispatch = {
			kind: "integration",
			agents: 0,
			succeeded: false,
			rejectedAgents: 0,
		};
		const prompt = integrationPrompt(correctedInput, items, unresolved);
		const callIntegrator = (text: string, label: string) =>
			session.callAgent(
				text,
				{
					label,
					phase: "Integrate",
					schema: toWorkflowSchema("integration"),
					...roles.integrate,
				},
				integration,
			);
		let integrated: ValidationResult<"integration">;
		try {
			const output = await callIntegrator(prompt, `統整：第 ${pass} 次`);
			integrated = validate("integration", output);
			// 格式不合格時最多修正 1 次，不佔用 maxIntegrationPasses
			if (!integrated.ok) {
				integration.rejectedAgents++;
				const fixed = await callIntegrator(
					formatCorrectionPrompt(prompt, output, integrated.issues),
					`統整：第 ${pass} 次格式修正`,
				);
				integrated = validate("integration", fixed);
			}
		} catch (error) {
			if (!(error instanceof AgentLimitReached)) throw error;
			return withStats(session.limitReached(items));
		}
		if (!integrated.ok) {
			lastIntegration = null;
			unresolved = integrated.issues.map((issue) => ({
				itemId: "*",
				problem: `統整員回傳的結果不符合格式：${formatIssue(issue)}`,
			}));
			continue;
		}
		lastIntegration = integrated.value;
		const review = reviewIntegration(correctedInput, items, lastIntegration);
		if (review.unresolved.length === 0) {
			runtime.log(`第 ${pass} 次統整完成`);
			integration.succeeded = true;
			const itinerary = completeItinerary(
				correctedInput.pack,
				items,
				review.unattributed,
				lastIntegration.itinerary,
			);
			return withStats(
				{
					status: "ready",
					itinerary,
					items,
					assumptions: review.assumptions,
				},
				itinerary,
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
		const retried = retryPlan(correctedInput, items, review.retries);
		const rerun = await session.research(retried.targets, retried.previous);
		// 退回重查不算沿用，所以只取合併後的項目、不看 reused
		const summary = session.summarize(retried.merge(rerun).items);
		if (summary.status !== "all-passed") return withStats(summary);
		items = summary.items;
	}
	runtime.log(`統整 ${limits.maxIntegrationPasses} 次仍有缺漏，請擁有者決定`);
	return withStats({
		status: "needs-owner-decision",
		items,
		unresolved,
		lastIntegration,
	});
}

function formatCorrectionPrompt(
	prompt: string,
	previous: unknown,
	issues: ContractIssue[],
): string {
	return [
		prompt,
		`你上一次回傳的統整結果不符合格式：\n${JSON.stringify(previous ?? null)}`,
		`驗證錯誤（欄位路徑：訊息）：\n${formatIssueList(issues)}`,
		"請只修正上述錯誤、其餘內容不要改，並回傳完整的統整結果。",
	].join("\n\n");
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

export interface IntegrationReview {
	unresolved: UnresolvedProblem[];
	assumptions: PlanAssumption[];
	unattributed: PlanAssumption[];
	/** 可退回的項目與各自要修正的問題。 */
	retries: Map<string, string[]>;
}

/** 是否涵蓋全部需求由程式拿需求清單逐條比對，不看統整員有沒有列出缺漏。 */
export function reviewIntegration(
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
		...suggestionIdClashes(items, result.itinerary).map((problem) => ({
			itemId: "*",
			problem,
		})),
		...unknownRequirementSources(input.requirements, result.itinerary).map(
			(problem) => ({ itemId: "*", problem }),
		),
		...budgetProblems(input.requirements.budget, result.itinerary).map(
			(problem) => ({ itemId: "*", problem }),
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
	return {
		unresolved,
		assumptions: attribution.assumptions,
		unattributed: attribution.unattributed,
		retries,
	};
}

/**
 * 每條審核假設都要有歸屬：被統整員合併進行程的，affects 是來源項目；沒被合併的原文單獨列出，不丟掉。
 * 歸屬有錯時無法判斷修正假設該重跑哪些項目，所以當成統整問題。
 */
function attributeAssumptions(
	input: PlanInput,
	items: PassedItem[],
	result: IntegrationResult,
): AssumptionAttribution {
	const reviewed = new Map(
		items.flatMap(({ itemId, assumptions }) =>
			assumptions.map(
				({ id, unobtainable }) => [id, { itemId, unobtainable }] as const,
			),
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
		const sources = from.flatMap((reviewId) => reviewed.get(reviewId) ?? []);
		const sourceItems = new Set(sources.map((source) => source.itemId));
		return {
			id,
			text,
			// 合併後文字可能被改寫，查不到與否看來源，不看文字
			unobtainable: sources.some((source) => source.unobtainable),
			affects: input.pack.items
				.map((item) => item.id)
				.filter((itemId) => sourceItems.has(itemId)),
		};
	});
	const unattributed = items.flatMap(({ itemId, assumptions }) =>
		assumptions
			.filter(({ id }) => !attributed.has(id))
			.map(
				(assumption): PlanAssumption => ({
					...assumption,
					affects: [itemId],
				}),
			),
	);
	for (const { id } of unattributed) {
		if (mergedIds.has(id)) {
			problems.push(
				`行程假設「${id}」與未歸屬的審核假設編號相同，請改用其他 id`,
			);
		}
	}
	return {
		assumptions: [...fromMerged, ...unattributed],
		unattributed,
		problems,
	};
}

interface AssumptionAttribution {
	assumptions: PlanAssumption[];
	/** 統整員沒合併的審核假設，要由程式補進行程資料。 */
	unattributed: PlanAssumption[];
	problems: string[];
}

function suggestionIds(items: PassedItem[]): string[] {
	return items.flatMap(({ suggestions }) => suggestions.map(({ id }) => id));
}

/** 補充建議會以自己的編號加進行前待辦，統整員的待辦不能先用掉這些 id。 */
function suggestionIdClashes(
	items: PassedItem[],
	itinerary: Itinerary,
): string[] {
	const reserved = new Set(suggestionIds(items));
	return itinerary.todos
		.filter((todo) => reserved.has(todo.id))
		.map((todo) => `行前待辦「${todo.id}」與補充建議的編號撞名，請改用其他 id`);
}

/** 來源引用的需求編號要存在於需求清單；行程契約只看得到行程本身，這裡才能比對。 */
function unknownRequirementSources(
	requirements: RequirementList,
	itinerary: Itinerary,
): string[] {
	const known = new Set(requirements.requirements.map(({ id }) => id));
	const problems: string[] = [];
	forEachProvenance(itinerary, (provenance, path) => {
		provenance.sources.forEach((source, index) => {
			if ("requirementId" in source && !known.has(source.requirementId)) {
				const where = [
					...path,
					"provenance",
					"sources",
					index,
					"requirementId",
				];
				problems.push(
					`找不到需求「${source.requirementId}」（${where.join(".")}）`,
				);
			}
		});
	});
	return problems;
}

/**
 * 預算摘要由程式拿需求清單的預算比對：上限超過預算要有理由，上限也不能低於逐筆金額的加總。
 * 加總排除 kind lodging 項目的 cost 與 getThere（mode flight）的 cost（預算通常不含住宿與機票）；
 * 統整員提示詞要求機票與住宿金額只記在這兩處，記在其他項目的 cost 仍會被加總，下限檢查就可能誤報。
 * 其他幣別無法在沒有匯率的情況下相加，改回報成問題，不默默跳過。
 */
function budgetProblems(
	budget: RequirementList["budget"],
	itinerary: Itinerary,
): string[] {
	const summary = itinerary.budgetSummary;
	if (!summary) {
		return ["行程缺少 budgetSummary，請填整趟估計總花費區間與估算依據"];
	}
	const { currency } = budget;
	const high = summary.high.home;
	if (high.currency !== currency) {
		return [
			`預算摘要的本國幣別是 ${high.currency}，與預算幣別 ${currency} 不同`,
		];
	}
	const problems: string[] = [];
	const overrun = high.amount > budget.amount;
	if (overrun && summary.overrunReason === undefined) {
		problems.push(
			`估計花費上限 ${high.amount} ${currency} 超過預算 ${budget.amount} ${currency}，要在 budgetSummary.overrunReason 說明理由或調降行程`,
		);
	}
	if (!overrun && summary.overrunReason !== undefined) {
		problems.push(
			`估計花費上限 ${high.amount} ${currency} 沒有超過預算 ${budget.amount} ${currency}，不要填 budgetSummary.overrunReason`,
		);
	}
	const entries = itinerary.days.flatMap((day) => day.timeline);
	const costs = entries.flatMap((entry) => [
		...(entry.kind === "lodging" ? [] : [{ id: entry.id, cost: entry.cost }]),
		...(entry.getThere?.mode === "flight"
			? []
			: [{ id: entry.id, cost: entry.getThere?.cost }]),
	]);
	const foreign = [
		...new Set(
			costs.flatMap(({ id, cost }) =>
				cost && cost.home.currency !== currency
					? [`${id} 的本國幣別是 ${cost.home.currency}`]
					: [],
			),
		),
	];
	if (foreign.length > 0) {
		problems.push(
			`逐筆金額 ${foreign.join("、")}，不是預算幣別 ${currency}，無法與預算比對`,
		);
	}
	const itemized = roundCents(
		costs.reduce(
			(total, { cost }) =>
				cost?.home.currency === currency ? total + cost.home.amount : total,
			0,
		),
	);
	if (high.amount < itemized) {
		problems.push(
			`估計花費上限 ${high.amount} ${currency} 低於行程逐筆金額加總 ${itemized} ${currency}`,
		);
	}
	return problems;
}

function roundCents(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * 查不到的資訊與補充建議要一條不漏地出現在行程資料，不靠統整員轉寫：
 * 沒被合併的審核假設補進 assumptions，補充建議加進行前待辦。
 */
function completeItinerary(
	pack: PlanInput["pack"],
	items: PassedItem[],
	unattributed: PlanAssumption[],
	itinerary: Itinerary,
): Itinerary {
	const titles = new Map(pack.items.map((item) => [item.id, item.title]));
	const todos = items.flatMap(({ itemId, suggestions }) =>
		suggestions.map(({ id, text }): Itinerary["todos"][number] => ({
			id,
			title: text,
			detail: `審核員對「${titles.get(itemId) ?? itemId}」的補充建議，出發前確認`,
			links: [],
			provenance: {
				status: "unconfirmed",
				sources: [],
				note: "審核員的補充建議，尚未查證",
			},
		})),
	);
	const assumptions = [
		...(itinerary.assumptions ?? []),
		...unattributed.map(({ id, text }) => ({ id, text })),
	];
	return {
		...itinerary,
		todos: [...itinerary.todos, ...todos],
		...(assumptions.length > 0 && { assumptions }),
	};
}

function uncoveredProblem(requirement: Requirement): string {
	return `需求 [${requirement.id}] 沒有被行程涵蓋：${requirement.text}`;
}

function retryPlan(
	input: PlanInput,
	items: PassedItem[],
	retries: Map<string, string[]>,
): RerunPlan {
	const targets = input.pack.items.flatMap((item): ResearchTarget[] => {
		const problems = retries.get(item.id);
		const passed = items.find((outcome) => outcome.itemId === item.id);
		if (!problems || !passed) return [];
		return [{ item, problems, prior: passed.research }];
	});
	return planRerun(input.pack, targets, items);
}

export function integrationPrompt(
	input: PlanInput,
	items: PassedItem[],
	unresolved: UnresolvedProblem[],
): string {
	const requirementLines = input.requirements.requirements
		.map((r) => `- [${r.id}] ${r.text}（適用：${r.appliesTo.join("、")}）`)
		.join("\n");
	const research = items.map(({ itemId, research }) => ({ itemId, research }));
	const reservedTodoIds = suggestionIds(items);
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
		[
			`各研究項目的審核標準（研究結果已照它通過審核）：\n${input.pack.items.map((item) => `- [${item.id}] ${item.rubric}`).join("\n")}`,
			"研究項目的審核標準已接受、或列為寫進建議不退回的做法，不要寫進 gaps；這些做法只有在違反需求、統整標準或造成跨項目衝突時才寫。其他缺漏照下面 gaps 的規則處理。",
		].join("\n"),
		`研究結果：\n${JSON.stringify(research)}`,
		assumptionLines
			? [
					`審核員先照假設通過的事（方括號內是審核假設編號）：\n${assumptionLines}`,
					"同義的假設合併成 itinerary.assumptions 的一條（自訂 id，不可與審核假設編號相同），並在 assumptionSources 列出它來自哪些審核假設編號；每條行程假設都要列來源。",
					"依賴假設的資訊（每天行程、practicalInfo 的預算或其他地方都一樣）在 provenance 填 assumptionIds、status 標 unconfirmed，note 說明待確認什麼，不可標 inferred；標 inferred 的資訊不填 assumptionIds。",
				].join("\n")
			: "",
		"擁有者在需求清單提供的資訊（例如旅遊保險理賠電話）放進行程時，provenance.sources 填 { requirementId: 需求編號 }（不是網址），status 可以標 verified；需求編號必須存在於上面的需求清單。",
		reservedTodoIds.length > 0
			? `審核員的補充建議會由程式以下列 id 加進行前待辦，不要重複寫，行前待辦也不可使用這些 id：${reservedTodoIds.join("、")}`
			: "",
		unresolved.length > 0
			? `上次統整未解決的問題：\n${unresolved.map((u) => `- （${u.itemId}）${u.problem}`).join("\n")}`
			: "",
		[
			`itinerary.budgetSummary 必填：整趟估計總花費的下限與上限（low、high，金額照 Money 規則雙幣別並附匯率日期，本國幣別要是預算幣別 ${input.requirements.budget.currency}）、includes（含哪些花費類別）與 basis（估算依據）。餐費也要估進去（用餐沒有逐筆金額時依餐廳價位推估），預算摘要的範圍照預算涵蓋範圍（${input.requirements.budget.covers}）；上限不得低於行程逐筆 cost 的加總（程式加總時不含 kind lodging 項目的 cost 與 getThere（mode flight）的 cost）。機票與住宿金額只能記在 getThere（mode flight）或 kind lodging 的項目，不要記在其他項目的 cost，否則會被算進加總。`,
			"估計上限超過預算時，在 budgetSummary.overrunReason 寫明超出多少（上限減預算，附幣別）與為什麼超支；沒超過就不要填。",
		].join("\n"),
		[
			"coveredRequirementIds 只列行程確實滿足的需求；例外：需求只差官方沒公布的資訊、而行程已照需求寫的退路、研究項目審核標準接受且不違反需求文字的替代做法或審核的待確認假設安排時，也算涵蓋，列進 coveredRequirementIds、不寫進 gaps，並在相關段落的 provenance status 標 unconfirmed、note 說明待確認什麼；有對應的審核假設時，先照上面的規則合併成 itinerary.assumptions，assumptionIds 填合併後的 itinerary.assumptions id（不是審核假設編號）；不要自己新增沒有來源的 itinerary.assumptions。行程明確違反需求時，仍要寫進 gaps。",
			"需求文字可以有不同解讀時，照比較嚴格、對擁有者比較保守的解讀安排（例如雨天備案就每天另排），並在相關段落的 provenance note 註明採用的解讀；嚴格解讀做不到才寫進 gaps。",
			"研究內容不足以解決的缺漏寫進 gaps，itemId 填該由哪個研究項目重查；無法歸屬單一項目時填「*」。",
			`缺漏要求項目改地點或時間時，problem 要寫明重查必須遵守的限制條件（${constraintKinds}）；越界的重查結果會被退回。`,
			"適用全部項目（*）的需求沒被滿足時，請在 gaps 指定一個研究項目負責，並在 requirementId 填該需求 id。",
		].join("\n"),
	]
		.filter(Boolean)
		.join("\n\n");
}

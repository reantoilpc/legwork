import type { Assumption } from "../contracts/assumption.js";
import {
	toWorkflowSchema,
	type ValidationResult,
	validate,
	type WorkflowSchema,
} from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type {
	Requirement,
	RequirementList,
} from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { RoundTally } from "./stats.js";

export interface AgentOptions {
	/** 含研究項目 id，進度畫面與呼叫端靠它辨識項目。 */
	label: string;
	phase?: string;
	schema?: WorkflowSchema;
	effort?: "low" | "medium" | "high";
}

export interface WorkflowRuntime {
	agent(prompt: string, options: AgentOptions): Promise<unknown>;
	parallel<T>(thunks: (() => Promise<T>)[]): Promise<(T | null)[]>;
	log(message: string): void;
}

export interface Limits {
	/** 一次研究審核迴圈最多研究幾輪（含第一次）；統整退回重查時重新計算。 */
	maxRounds: number;
	/** 整次規劃最多派出幾個 agent。 */
	maxAgents: number;
}

export const defaultLimits: Limits = { maxRounds: 3, maxAgents: 60 };

export interface ResearchReviewInput {
	requirements: RequirementList;
	pack: PackDefinition;
	/** 含時區的 ISO 8601 時間；Workflow 腳本不能自己讀時鐘。 */
	now: string;
	limits?: Partial<Limits>;
}

type ResearchItem = PackDefinition["items"][number];

/** 審核員提出的假設；id 為 `${itemId}-a${n}`，n 從 1 起，依審核結果中的順序。 */
export type ReviewAssumption = Assumption;

export interface PassedItem {
	itemId: string;
	status: "passed";
	rounds: number;
	research: ResearchResult;
	verdict: ReviewVerdict;
	assumptions: ReviewAssumption[];
}

/** 項目最後一份合格的研究與審核結果；verdict 只會是針對這份 research 的審核。 */
export interface LastAttempt {
	research: ResearchResult | null;
	verdict: ReviewVerdict | null;
}

/** 失敗原因是流程狀況，擁有者答不了，所以和要問擁有者的問題分開。 */
export interface StuckReport {
	itemId: string;
	/** 各輪審核員列出的 questionsForOwner，去重後依出現順序；可能為空。 */
	questions: string[];
	/** 最後一輪不通過的原因，一定不為空。 */
	problems: string[];
}

export interface StuckItem extends StuckReport {
	status: "stuck";
	rounds: number;
	lastAttempt: LastAttempt;
}

/** 撞到 agent 總數上限而沒跑完的項目。 */
export interface InterruptedItem {
	itemId: string;
	status: "interrupted";
	lastAttempt: LastAttempt;
}

export type ItemOutcome = PassedItem | StuckItem | InterruptedItem;

export type ResearchReviewResult =
	| { status: "all-passed"; agentsUsed: number; items: PassedItem[] }
	| {
			status: "needs-owner-input";
			agentsUsed: number;
			items: ItemOutcome[];
			stuck: StuckReport[];
	  }
	| {
			status: "agent-limit-reached";
			agentsUsed: number;
			items: ItemOutcome[];
			/** 撞到上限前已卡住的項目，與 needs-owner-input 一樣彙整，擁有者不必等重跑才看到。 */
			stuck: StuckReport[];
	  };

export async function runResearchReview(
	runtime: WorkflowRuntime,
	input: ResearchReviewInput,
): Promise<ResearchReviewResult> {
	const session = new ResearchSession(
		runtime,
		input,
		resolveLimits(input.limits),
	);
	return session.summarize(await session.research(session.allItems()));
}

/** 一次規劃共用的 agent 計數與輸入；統整後退回重查也用同一個，才不會繞過上限。 */
export class ResearchSession {
	private used = 0;
	private readonly rounds = new Map<string, RoundTally[]>();

	constructor(
		private readonly runtime: WorkflowRuntime,
		private readonly input: ResearchReviewInput,
		private readonly limits: Limits,
	) {
		assertEveryItemHasRequirements(input);
	}

	get agentsUsed(): number {
		return this.used;
	}

	/** 超過上限時丟出 AgentLimitReached。 */
	callAgent(prompt: string, options: AgentOptions): Promise<unknown> {
		if (this.used >= this.limits.maxAgents) throw new AgentLimitReached();
		this.used++;
		return this.runtime.agent(prompt, options);
	}

	/** 這次規劃中該項目各輪的 agent 數，依時間順序；統整退回重查的輪接在後面。 */
	roundsOf(itemId: string): RoundTally[] {
		return this.rounds.get(itemId) ?? [];
	}

	allItems(): ResearchTarget[] {
		return this.input.pack.items.map((item) => ({
			item,
			problems: [],
			prior: null,
		}));
	}

	summarize(items: ItemOutcome[]): ResearchReviewResult {
		const agentsUsed = this.used;
		const stuck = items
			.filter((outcome) => outcome.status === "stuck")
			.map(({ itemId, questions, problems }) => ({
				itemId,
				questions,
				problems,
			}));
		if (items.some((outcome) => outcome.status === "interrupted")) {
			return this.limitReached(items, stuck);
		}
		const passed = items.filter((outcome) => outcome.status === "passed");
		if (passed.length === items.length) {
			return { status: "all-passed", agentsUsed, items: passed };
		}
		return { status: "needs-owner-input", agentsUsed, items, stuck };
	}

	limitReached(
		items: ItemOutcome[],
		stuck: StuckReport[] = [],
	): Extract<ResearchReviewResult, { status: "agent-limit-reached" }> {
		this.runtime.log(`agent 數量達到上限 ${this.limits.maxAgents}，停止規劃`);
		return {
			status: "agent-limit-reached",
			agentsUsed: this.used,
			items,
			stuck,
		};
	}

	/** 平行跑各項目的研究與審核迴圈，回傳順序與 targets 相同。 */
	async research(targets: ResearchTarget[]): Promise<ItemOutcome[]> {
		const { runtime, input, limits } = this;
		// parallel 會把例外吞成 null，所以撞到上限必須在項目內攔下，null 才只代表其他失敗
		const researchAndReview = async ({
			item,
			problems: initialProblems,
			prior,
		}: ResearchTarget): Promise<ItemOutcome> => {
			const requirements = applicableRequirements(input.requirements, item);
			let last: LastAttempt = { research: prior, verdict: null };
			let problems = initialProblems;
			// 要問擁有者的問題重查也解決不了，各輪的都要留到最後
			const ownerQuestions = new Set<string>();
			const tallies = this.rounds.get(item.id) ?? [];
			this.rounds.set(item.id, tallies);
			try {
				for (let round = 1; round <= limits.maxRounds; round++) {
					const tally: RoundTally = { agents: 0, passed: false };
					tallies.push(tally);
					const dispatch = (prompt: string, options: AgentOptions) => {
						const reply = this.callAgent(prompt, options);
						tally.agents++;
						return reply;
					};
					const researched: ValidationResult<"research"> = validate(
						"research",
						await dispatch(
							researchPrompt(
								input,
								item,
								requirements,
								last.research,
								problems,
							),
							{
								label: `研究：${item.title}（${item.id}）第 ${round} 輪`,
								phase: "Research",
								schema: toWorkflowSchema("research"),
							},
						),
					);
					last = { research: last.research, verdict: null };
					if (!researched.ok) {
						problems = ["研究員沒有回傳符合格式的研究結果"];
						continue;
					}
					const research = researched.value;
					last = { research, verdict: null };

					const reviewed = validateVerdict(
						await dispatch(reviewPrompt(item, requirements, research), {
							label: `審核：${item.title}（${item.id}）第 ${round} 輪`,
							phase: "Research",
							schema: toWorkflowSchema("verdict"),
							effort: "high",
						}),
					);
					if (!reviewed.ok) {
						problems = ["審核員沒有回傳符合格式的審核結果"];
						continue;
					}
					const verdict = reviewed.value;
					last = { research, verdict };
					for (const question of verdict.questionsForOwner) {
						ownerQuestions.add(question);
					}

					const unmet = unmetRequirements(verdict, requirements);
					if (verdict.pass && unmet.length === 0) {
						runtime.log(`${item.title} 第 ${round} 輪通過`);
						tally.passed = true;
						return {
							itemId: item.id,
							status: "passed",
							rounds: round,
							research,
							verdict,
							assumptions: verdict.assumptions.map((text, index) => ({
								id: `${item.id}-a${index + 1}`,
								text,
							})),
						};
					}
					// 研究員查不出只有擁有者知道的事，再重查只是白花 agent
					if (
						unmet.length === 0 &&
						verdict.fixes.length === 0 &&
						verdict.questionsForOwner.length > 0
					) {
						runtime.log(`${item.title} 第 ${round} 輪只剩要問擁有者的問題`);
						return stuck(round, ["只剩要問擁有者的問題，重查無法解決"]);
					}
					runtime.log(`${item.title} 第 ${round} 輪未通過`);
					problems = reviewProblems(verdict, unmet);
				}
			} catch (error) {
				if (!(error instanceof AgentLimitReached)) throw error;
				return { itemId: item.id, status: "interrupted", lastAttempt: last };
			}
			return stuck(limits.maxRounds, problems);

			function stuck(rounds: number, reasons: string[]): StuckItem {
				return {
					itemId: item.id,
					status: "stuck",
					rounds,
					lastAttempt: last,
					questions: [...ownerQuestions],
					problems: reasons,
				};
			}
		};

		const outcomes = await runtime.parallel(
			targets.map((target) => () => researchAndReview(target)),
		);
		return targets.map(
			({ item }, index): ItemOutcome =>
				outcomes[index] ?? {
					itemId: item.id,
					status: "stuck",
					rounds: 0,
					lastAttempt: noAttempt(),
					questions: [],
					problems: ["研究流程異常中止，請重新規劃這個項目"],
				},
		);
	}
}

export class AgentLimitReached extends Error {}

/** 要研究的項目，以及研究員一開始就要修正的問題與上一版研究。 */
export interface ResearchTarget {
	item: ResearchItem;
	problems: string[];
	prior: ResearchResult | null;
}

function assertEveryItemHasRequirements(input: ResearchReviewInput): void {
	// 審核結果判通過時至少要有一筆逐條檢查，沒有適用需求的項目永遠過不了，與其燒掉 agent 不如先擋下
	const uncovered = input.pack.items.filter(
		(item) => applicableRequirements(input.requirements, item).length === 0,
	);
	if (uncovered.length > 0) {
		throw new Error(
			`需求清單沒有涵蓋這些研究項目：${uncovered.map((item) => item.id).join("、")}`,
		);
	}
}

function noAttempt(): LastAttempt {
	return { research: null, verdict: null };
}

/** 未給的上限用預設值；給了就必須是正整數。 */
export function resolvePositiveLimit(
	field: string,
	value: number | undefined,
	fallback: number,
): number {
	if (value === undefined) return fallback;
	if (!Number.isInteger(value) || value <= 0) {
		throw new RangeError(`limits.${field} 必須是正整數，收到 ${value}`);
	}
	return value;
}

export function resolveLimits(given: Partial<Limits> = {}): Limits {
	const resolve = (field: keyof Limits): number =>
		resolvePositiveLimit(field, given[field], defaultLimits[field]);
	return { maxRounds: resolve("maxRounds"), maxAgents: resolve("maxAgents") };
}

function applicableRequirements(
	list: RequirementList,
	item: ResearchItem,
): Requirement[] {
	return list.requirements.filter(
		(requirement) =>
			requirement.appliesTo.includes("*") ||
			requirement.appliesTo.includes(item.id),
	);
}

/** 審核員自稱通過不算數：每一條適用需求都要有符合的逐條檢查。 */
function unmetRequirements(
	verdict: ReviewVerdict,
	requirements: Requirement[],
): Requirement[] {
	const met = new Set(
		verdict.checks
			.filter((check) => check.met)
			.map((check) => check.requirementId),
	);
	return requirements.filter((requirement) => !met.has(requirement.id));
}

/**
 * 審核員自稱通過本來就不算數。實測（#13）審核員常判通過卻附上修正意見或問題，
 * 契約只對通過另加一致性規則；與其把整份審核當成格式錯誤丟掉，改當成不通過讀取，保留修正意見與問題。
 */
function validateVerdict(raw: unknown): ValidationResult<"verdict"> {
	const result = validate("verdict", raw);
	if (result.ok || !isClaimingPass(raw)) return result;
	return validate("verdict", { ...raw, pass: false });
}

function isClaimingPass(raw: unknown): raw is { pass: true } {
	return (
		typeof raw === "object" &&
		raw !== null &&
		"pass" in raw &&
		raw.pass === true
	);
}

function reviewProblems(
	verdict: ReviewVerdict,
	unmet: Requirement[],
): string[] {
	if (verdict.fixes.length > 0) return verdict.fixes;
	if (unmet.length > 0) {
		return [`以下需求沒有被確認符合：${unmet.map((r) => r.text).join("、")}`];
	}
	return ["審核員判定不通過，但沒有說明原因或修正意見"];
}

function requirementLines(requirements: Requirement[]): string {
	return requirements.map((r) => `- [${r.id}] ${r.text}`).join("\n");
}

function researchPrompt(
	input: ResearchReviewInput,
	item: ResearchItem,
	requirements: Requirement[],
	prior: ResearchResult | null,
	problems: string[],
): string {
	return [
		`你是研究員，負責「${item.title}」。現在時間：${input.now}。`,
		`研究重點：${item.researchBrief}`,
		`必須滿足的需求：\n${requirementLines(requirements)}`,
		input.pack.lessons ? `過去的教訓：\n${input.pack.lessons}` : "",
		prior ? `上一版研究結果：\n${JSON.stringify(prior)}` : "",
		problems.length > 0
			? `上一輪要修正的問題：\n${problems.map((p) => `- ${p}`).join("\n")}`
			: "",
		"每個主張附來源網址與擷取時間；查不到來源的標為 inferred，不可捏造。",
	]
		.filter(Boolean)
		.join("\n\n");
}

function reviewPrompt(
	item: ResearchItem,
	requirements: Requirement[],
	research: ResearchResult,
): string {
	return [
		`你是審核員一號，審核「${item.title}」的研究結果。預設立場是挑錯，不確定就判不通過。`,
		`逐條檢查以下需求，每一條都要回一筆 checks：\n${requirementLines(requirements)}`,
		`審核標準：\n${item.rubric}`,
		`研究結果：\n${JSON.stringify(research)}`,
		[
			"能靠再研究解決的問題寫進 fixes。",
			"只有擁有者能決定、而且答案會推翻安排的事寫進 questionsForOwner，例如小孩年紀不符合景點的限制；有這種問題就不能通過。",
			"先照某個假設安排、事後再向擁有者確認也行得通的事寫進 assumptions，例如「假設飯店在東京站附近」「13:00 前到飯店即可」；有假設不妨礙通過。",
		].join("\n"),
	].join("\n\n");
}

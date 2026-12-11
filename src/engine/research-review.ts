import type { Assumption, ReviewAssumption } from "../contracts/assumption.js";
import {
	type ContractIssue,
	formatIssueList,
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
import { findItem, type ResearchItem, titleList } from "./pack-items.js";
import { roles } from "./roles.js";
import { type Dispatch, DispatchLedger } from "./stats.js";

export interface AgentOptions {
	/** 含研究項目 id，進度畫面與呼叫端靠它辨識項目。 */
	label: string;
	phase?: string;
	schema?: WorkflowSchema;
	effort?: "low" | "medium" | "high";
	/** 指向資料 repo 的 `.claude/agents/<agentType>.md`，該檔 frontmatter 的 model 決定 agent 使用的模型。 */
	agentType?: string;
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

/** 審核員的補充建議；id 為 `${itemId}-s${n}`，n 從 1 起，會成為行前待辦的 id。 */
export type ReviewSuggestion = Assumption;

export interface PassedItem {
	itemId: string;
	status: "passed";
	rounds: number;
	/** 通過審核那次規劃的 now；沿用上次結果時保留原值，接續時用來判斷是否過期。 */
	researchedAt: string;
	research: ResearchResult;
	verdict: ReviewVerdict;
	/** id 為 `${itemId}-a${n}`，n 從 1 起：先是審核假設，再接查不到的資訊。 */
	assumptions: ReviewAssumption[];
	suggestions: ReviewSuggestion[];
}

/** 項目最後一份合格的研究與審核結果；verdict 只會是針對這份 research 的審核。 */
export interface LastAttempt {
	research: ResearchResult | null;
	verdict: ReviewVerdict | null;
}

/**
 * 項目為什麼停下來：
 * - `no-progress`：連續兩輪合格審核結果之間沒有進展，輪數還沒用完就停。
 * - `max-rounds`：輪數用完仍沒通過。
 * - `owner-questions-only`：只剩要問擁有者的問題，重查解決不了。
 * - `aborted`：研究流程異常中止。
 * - `dependency-not-passed`：依賴的項目沒有通過審核，這個項目沒有研究。
 */
export type StopReason =
	| "no-progress"
	| "max-rounds"
	| "owner-questions-only"
	| "aborted"
	| "dependency-not-passed";

/** 失敗原因是流程狀況，擁有者答不了，所以和要問擁有者的問題分開。 */
export interface StuckReport {
	itemId: string;
	stopReason: StopReason;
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

export type ResearchOutcome =
	| { status: "all-passed"; items: PassedItem[] }
	| {
			status: "needs-owner-input";
			items: ItemOutcome[];
			stuck: StuckReport[];
	  }
	| {
			status: "agent-limit-reached";
			items: ItemOutcome[];
			/** 撞到上限前已卡住的項目，與 needs-owner-input 一樣彙整，擁有者不必等重跑才看到。 */
			stuck: StuckReport[];
	  };

export type ResearchReviewResult = ResearchOutcome & { agentsUsed: number };

export async function runResearchReview(
	runtime: WorkflowRuntime,
	input: ResearchReviewInput,
): Promise<ResearchReviewResult> {
	const session = new ResearchSession(
		runtime,
		input,
		resolveLimits(input.limits),
	);
	const outcome = session.summarize(await session.research(session.allItems()));
	return { ...outcome, agentsUsed: session.agentsUsed };
}

/** 一次規劃共用的 agent 計數與輸入；統整後退回重查也用同一個，才不會繞過上限。 */
export class ResearchSession {
	readonly ledger = new DispatchLedger();

	constructor(
		private readonly runtime: WorkflowRuntime,
		private readonly input: ResearchReviewInput,
		private readonly limits: Limits,
	) {
		assertEveryItemHasRequirements(input);
	}

	get agentsUsed(): number {
		return this.ledger.agents;
	}

	/** 派出的 agent 記在 dispatch 名下；超過上限時丟出 AgentLimitReached。 */
	callAgent(
		prompt: string,
		options: AgentOptions,
		dispatch: Dispatch,
	): Promise<unknown> {
		if (this.ledger.agents >= this.limits.maxAgents) {
			throw new AgentLimitReached();
		}
		this.ledger.record(dispatch);
		return this.runtime.agent(prompt, options);
	}

	allItems(): ResearchTarget[] {
		return this.input.pack.items.map(freshTarget);
	}

	summarize(items: ItemOutcome[]): ResearchOutcome {
		const stuck = items
			.filter((outcome) => outcome.status === "stuck")
			.map(({ itemId, stopReason, questions, problems }) => ({
				itemId,
				stopReason,
				questions,
				problems,
			}));
		if (items.some((outcome) => outcome.status === "interrupted")) {
			return this.limitReached(items, stuck);
		}
		const passed = items.filter((outcome) => outcome.status === "passed");
		if (passed.length === items.length) {
			return { status: "all-passed", items: passed };
		}
		return { status: "needs-owner-input", items, stuck };
	}

	limitReached(
		items: ItemOutcome[],
		stuck: StuckReport[] = [],
	): Extract<ResearchOutcome, { status: "agent-limit-reached" }> {
		this.runtime.log(`agent 數量達到上限 ${this.limits.maxAgents}，停止規劃`);
		return {
			status: "agent-limit-reached",
			items,
			stuck,
		};
	}

	/**
	 * 依賴排序後逐層平行跑各項目的研究與審核迴圈，回傳順序與 targets 相同。
	 * targets 之外被依賴的項目，其通過結果取自 previous（上次全部通過的項目）。
	 */
	async research(
		targets: ResearchTarget[],
		previous: PassedItem[] = [],
	): Promise<ItemOutcome[]> {
		const { runtime, input, limits } = this;
		const outcomes = new Map<string, ItemOutcome>();
		const dependencyOutcome = (itemId: string): ItemOutcome => {
			const outcome =
				outcomes.get(itemId) ??
				previous.find((passed) => passed.itemId === itemId);
			if (!outcome) {
				throw new Error(`依賴的研究項目「${itemId}」沒有研究結果`);
			}
			return outcome;
		};
		const dependencyResearch = (item: ResearchItem): DependencyResearch[] =>
			(item.dependsOn ?? []).flatMap((dependency) => {
				const outcome = dependencyOutcome(dependency);
				const dependencyItem = findItem(input.pack, dependency);
				return outcome.status === "passed" && dependencyItem
					? [{ item: dependencyItem, research: outcome.research }]
					: [];
			});
		/** 依賴沒通過就不研究；有項目被中斷以中斷論，其餘算卡住。 */
		const blockedBy = (item: ResearchItem): ItemOutcome | null => {
			const failed = (item.dependsOn ?? [])
				.map(dependencyOutcome)
				.filter((outcome) => outcome.status !== "passed");
			if (failed.length === 0) return null;
			if (failed.some((outcome) => outcome.status === "interrupted")) {
				return {
					itemId: item.id,
					status: "interrupted",
					lastAttempt: noAttempt(),
				};
			}
			return {
				itemId: item.id,
				status: "stuck",
				stopReason: "dependency-not-passed",
				rounds: 0,
				lastAttempt: noAttempt(),
				questions: [],
				problems: [
					`依賴的項目${titleList(
						input.pack,
						failed.map(({ itemId }) => itemId),
					)}沒有通過審核，尚未研究`,
				],
			};
		};
		// parallel 會把例外吞成 null，所以撞到上限必須在項目內攔下，null 才只代表其他失敗
		const researchAndReview = async ({
			item,
			problems: initialProblems,
			prior,
		}: ResearchTarget): Promise<ItemOutcome> => {
			const requirements = applicableRequirements(input.requirements, item);
			const dependencies = dependencyResearch(item);
			let last: LastAttempt = { research: prior, verdict: null };
			let problems = initialProblems;
			// 重查原因整個項目迴圈都保留；第 2 輪起 problems 換成審核員自己的問題，不留著就會丟掉統整員寫的限制條件
			const rerunReasons = prior !== null ? initialProblems : [];
			// 要問擁有者的問題重查也解決不了，各輪的都要留到最後
			const ownerQuestions = new Set<string>();
			// 上一輪的合格審核結果；那一輪格式不合格時為 null，不拿來比較進展
			let previousVerdict: ReviewVerdict | null = null;
			// 最近一次合格審核對應的研究結果與當時退回的問題；第 1 輪開始時為 null，格式不合格的輪次不更新
			let baseline: ReviewBaseline | null = null;
			this.ledger.researching(item.id);
			try {
				for (let round = 1; round <= limits.maxRounds; round++) {
					const thisRound: Dispatch = {
						kind: "round",
						itemId: item.id,
						agents: 0,
					};
					const callAgentThisRound = (prompt: string, options: AgentOptions) =>
						this.callAgent(prompt, options, thisRound);
					const researched: ValidationResult<"research"> = validate(
						"research",
						await callAgentThisRound(
							researchPrompt(
								input,
								item,
								requirements,
								last.research,
								{ problems, rerunReasons },
								dependencies,
								baseline !== null,
							),
							{
								label: `研究：${item.title}（${item.id}）第 ${round} 輪`,
								phase: "Research",
								schema: toWorkflowSchema("research"),
								...roles.research,
							},
						),
					);
					last = { research: last.research, verdict: null };
					if (!researched.ok) {
						previousVerdict = null;
						problems = withPendingFixes(
							researchFormatFailure(researched.issues),
							baseline?.problems ?? initialProblems,
						);
						continue;
					}
					const research: ResearchResult = researched.value;
					last = { research, verdict: null };

					const reviewed = validateVerdict(
						await callAgentThisRound(
							reviewPrompt(
								item,
								requirements,
								research,
								rerunReasons,
								dependencies,
								baseline,
							),
							{
								label: `審核：${item.title}（${item.id}）第 ${round} 輪`,
								phase: "Research",
								schema: toWorkflowSchema("verdict"),
								...roles.review,
							},
						),
					);
					if (!reviewed.ok) {
						previousVerdict = null;
						problems = withPendingFixes(
							"審核員沒有回傳符合格式的審核結果",
							baseline?.problems ?? initialProblems,
						);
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
						return {
							itemId: item.id,
							status: "passed",
							rounds: round,
							researchedAt: input.now,
							research,
							verdict,
							assumptions: reviewAssumptions(item.id, verdict),
							suggestions: verdict.suggestions.map((text, index) => ({
								id: `${item.id}-s${index + 1}`,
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
						return stuck(round, "owner-questions-only", [
							"只剩要問擁有者的問題，重查無法解決",
						]);
					}
					const reviewedProblems = baseline?.problems ?? null;
					problems = reviewProblems(verdict, unmet);
					baseline = { research, problems };
					if (
						round < limits.maxRounds &&
						previousVerdict &&
						!madeProgress(
							previousVerdict,
							verdict,
							requirements,
							reviewedProblems,
						)
					) {
						runtime.log(`${item.title} 第 ${round} 輪沒有進展，停止重查`);
						return stuck(round, "no-progress", problems);
					}
					runtime.log(`${item.title} 第 ${round} 輪未通過`);
					previousVerdict = verdict;
				}
			} catch (error) {
				if (!(error instanceof AgentLimitReached)) throw error;
				return { itemId: item.id, status: "interrupted", lastAttempt: last };
			}
			return stuck(limits.maxRounds, "max-rounds", problems);

			function stuck(
				rounds: number,
				stopReason: StopReason,
				reasons: string[],
			): StuckItem {
				return {
					itemId: item.id,
					status: "stuck",
					stopReason,
					rounds,
					lastAttempt: last,
					questions: [...ownerQuestions],
					problems: reasons,
				};
			}
		};

		let waiting = targets;
		while (waiting.length > 0) {
			const inTargets = new Set(waiting.map(({ item }) => item.id));
			const ready = waiting.filter(({ item }) =>
				(item.dependsOn ?? []).every(
					(dependency) => !inTargets.has(dependency),
				),
			);
			if (ready.length === 0) {
				throw new Error(
					`研究項目的依賴無法排出順序：${waiting.map(({ item }) => item.id).join("、")}`,
				);
			}
			waiting = waiting.filter((target) => !ready.includes(target));
			const blocked = new Map<ResearchTarget, ItemOutcome>();
			for (const target of ready) {
				const outcome = blockedBy(target.item);
				if (outcome) blocked.set(target, outcome);
			}
			const runnable = ready.filter((target) => !blocked.has(target));
			const results = await runtime.parallel(
				runnable.map((target) => () => researchAndReview(target)),
			);
			runnable.forEach(({ item }, index) => {
				outcomes.set(
					item.id,
					results[index] ?? {
						itemId: item.id,
						status: "stuck",
						stopReason: "aborted",
						rounds: 0,
						lastAttempt: noAttempt(),
						questions: [],
						problems: ["研究流程異常中止，請重新規劃這個項目"],
					},
				);
			});
			for (const [{ item }, outcome] of blocked) outcomes.set(item.id, outcome);
		}
		return targets.map(({ item }) => {
			const outcome = outcomes.get(item.id);
			if (!outcome) throw new Error(`研究項目「${item.id}」沒有結果`);
			return outcome;
		});
	}
}

export class AgentLimitReached extends Error {}

/** 要研究的項目，以及研究員一開始就要修正的問題與上一版研究。 */
export interface ResearchTarget {
	item: ResearchItem;
	problems: string[];
	prior: ResearchResult | null;
}

/** 沒有上次研究可參考、從頭研究的項目。 */
export function freshTarget(item: ResearchItem): ResearchTarget {
	return { item, problems: [], prior: null };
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

export function applicableRequirements(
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
export function unmetRequirements(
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

// 研究員只看得到退回的問題，沒寫出是哪個欄位不符，它會一再犯同樣的錯（#22 沙箱實跑）
function researchFormatFailure(issues: ContractIssue[]): string {
	return `研究員沒有回傳符合格式的研究結果，驗證錯誤（欄位路徑：訊息）：\n${formatIssueList(issues)}`;
}

/**
 * 審核員自稱通過本來就不算數。實測（#13）審核員常判通過卻附上修正意見或問題，
 * 契約只對通過另加一致性規則；與其把整份審核當成格式錯誤丟掉，改當成不通過讀取，保留修正意見與問題。
 */
export function validateVerdict(raw: unknown): ValidationResult<"verdict"> {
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

/** 查不到的資訊也當成待確認的假設，沿用假設的歸屬與更正流程，擁有者才看得到。 */
function reviewAssumptions(
	itemId: string,
	verdict: ReviewVerdict,
): ReviewAssumption[] {
	const notes = [
		...verdict.assumptions.map((text) => ({ text, unobtainable: false })),
		...verdict.unobtainable.map(({ text, triedSources }) => ({
			text: `查不到：${text}（試過：${triedSources.join("、")}）；先依需求的退路或同類設施的常見情況安排，出發前再確認`,
			unobtainable: true,
		})),
	];
	return notes.map((note, index) => ({
		id: `${itemId}-a${index + 1}`,
		...note,
	}));
}

/**
 * 有進展的情況：沒達成的需求和上一輪不同（有需求變成達成，或出現新的沒達成需求，即安排改了），
 * 或審核員回報上一輪退回的問題至少修好一條。fixes 條數不列入：研究員換了安排後審核員常挑出新問題（#65 沙箱實跑）。
 * 回報條數和 reviewedProblems 對得上才算有效回報：有效回報有修好的就是進展；沒修好時只比需求集合
 * （上一輪需求都已達成、只剩 fixes 也比得了：集合沒變就是沒進展）。
 * 沒有有效回報（欄位缺漏、或條數對不上）時只比需求集合，上一輪需求都已達成就無從比較，視為有進展。
 */
function madeProgress(
	previous: ReviewVerdict,
	current: ReviewVerdict,
	requirements: Requirement[],
	reviewedProblems: string[] | null,
): boolean {
	const report = current.previousProblemsFixed;
	const validReport =
		report !== undefined &&
		reviewedProblems !== null &&
		report.length === reviewedProblems.length;
	if (validReport && report.some((entry) => entry.fixed)) return true;
	const ids = (verdict: ReviewVerdict) =>
		unmetRequirements(verdict, requirements).map((r) => r.id);
	const before = ids(previous);
	if (before.length === 0 && !validReport) return true;
	const after = new Set(ids(current));
	return after.size !== before.length || before.some((id) => !after.has(id));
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

/** 格式錯誤的下一輪仍要修還沒解決的問題（最近一次審核退回的；沒有比對基準時是一開始帶進來的 initialProblems，例如統整退回、revise、接續、依賴項目重查），下一輪的審核會檢查它們。 */
function withPendingFixes(formatError: string, pending: string[]): string[] {
	return [formatError, ...pending];
}

/** 聚焦重審的比對基準：最近一次合格審核對應的研究結果，與當時退回的問題。 */
interface ReviewBaseline {
	research: ResearchResult;
	problems: string[];
}

/** 這個項目依賴的項目，已通過審核的研究結果。 */
interface DependencyResearch {
	item: ResearchItem;
	research: ResearchResult;
}

function dependencyBlock(
	dependencies: DependencyResearch[],
	instruction: string,
): string {
	if (dependencies.length === 0) return "";
	return [
		`依賴項目已通過審核的研究結果（${instruction}）：`,
		...dependencies.map(
			({ item, research }) =>
				`依賴項目「${item.title}」：\n${JSON.stringify(research)}`,
		),
	].join("\n");
}

function requirementLines(requirements: Requirement[]): string {
	return requirements.map((r) => `- [${r.id}] ${r.text}`).join("\n");
}

function focusedFixesRule(hasRerunReasons: boolean): string {
	const kinds = [
		"(a) 當時退回、這輪沒修好的問題；",
		"(b) 這輪改動的地方的問題；",
		"(c) 沒改動、但違反需求（met: false）的內容。",
		...(hasRerunReasons
			? [`(d) 違反重查原因寫明的限制條件（${constraintKinds}）的內容。`]
			: []),
	];
	return `重審的優先規則（與上面的規定衝突時以此為準）：fixes 只能放${kinds.length === 4 ? "四" : "三"}種問題：${kinds.join("")}`;
}

// 統整、研究、審核三段提示詞用同一串字，限制條件的說法才不會各寫各的
export const constraintKinds = "地點範圍、時段、要接上的前後行程";

// 重查原因也來自依賴項目重查、接續與更正假設，不一定寫了限制條件
function rerunReasonBlock(rerunReasons: string[], instruction: string): string {
	if (rerunReasons.length === 0) return "";
	return `這次重查的原因：\n${rerunReasons.map((p) => `- ${p}`).join("\n")}\n\n${instruction}`;
}

function researchPrompt(
	input: ResearchReviewInput,
	item: ResearchItem,
	requirements: Requirement[],
	prior: ResearchResult | null,
	{ problems, rerunReasons }: { problems: string[]; rerunReasons: string[] },
	dependencies: DependencyResearch[],
	focusOnProblems: boolean,
): string {
	const otherProblems = problems.filter((p) => !rerunReasons.includes(p));
	return [
		`你是研究員，負責「${item.title}」。現在時間：${input.now}。`,
		`研究重點：${item.researchBrief}`,
		dependencyBlock(
			dependencies,
			"只針對這些結果實際安排的內容研究，不要另查沒排進去的",
		),
		`必須滿足的需求：\n${requirementLines(requirements)}`,
		input.pack.lessons ? `過去的教訓：\n${input.pack.lessons}` : "",
		prior ? `上一版研究結果：\n${JSON.stringify(prior)}` : "",
		rerunReasonBlock(
			rerunReasons,
			`重查原因若寫明限制條件（${constraintKinds}），不能違反；限制內確實找不到時，照實寫明試過什麼，不要越界另找。`,
		),
		otherProblems.length > 0
			? `上一輪要修正的問題：\n${otherProblems.map((p) => `- ${p}`).join("\n")}`
			: "",
		focusOnProblems
			? "這是重查：只修正上一輪要修正的問題，其他段落維持原樣、不要重寫；只有問題本身需要換景點或換路線時才換。"
			: "",
		"每個主張附來源網址與擷取時間；查不到來源的標為 inferred，不可捏造。",
		"需求的達成要靠官方沒公布的資訊時，寫明試過哪些來源，並照需求寫的退路安排；不要為了查不到的細節放棄排程。",
	]
		.filter(Boolean)
		.join("\n\n");
}

export function reviewPrompt(
	item: ResearchItem,
	requirements: Requirement[],
	research: ResearchResult,
	rerunReasons: string[],
	dependencies: DependencyResearch[],
	baseline: ReviewBaseline | null,
): string {
	return [
		`你是審核員一號，審核「${item.title}」的研究結果。預設立場是挑錯，不確定就判不通過；官方沒公布的資訊依下方的規則處理，不算不確定。`,
		dependencyBlock(dependencies, "研究結果要對得上這些安排"),
		`逐條檢查以下需求，每一條都要回一筆 checks：\n${requirementLines(requirements)}`,
		`審核標準：\n${item.rubric}`,
		"這個項目不涉及、研究結果也沒有違反的需求（例如沒有午睡安排的項目遇到午睡時段的需求），該條 check 判 met: true，evidence 寫「本項目不涉及」。",
		rerunReasonBlock(
			rerunReasons,
			`這是重查：檢查重查原因有沒有修好，沒修好的寫進 fixes。不是每條原因都寫了限制條件；只有原因明確寫明限制條件（${constraintKinds}）時才檢查有沒有被遵守，越界的結果寫進 fixes。只有在原因明確寫明限制條件、研究員照實寫明試過什麼、而且試過的做法合理時，限制內確實找不到符合的結果才不寫進 fixes，改寫進 questionsForOwner 讓擁有者決定；這不能取代「官方明明查得到卻沒查」的 fixes。`,
		),
		baseline
			? [
					`最近一次審核的研究結果：\n${JSON.stringify(baseline.research)}`,
					`當時退回的問題：\n${baseline.problems.map((p) => `- ${p}`).join("\n")}`,
					"這是重審，請比對最近一次審核的研究結果與下方研究結果，找出這輪改了哪些地方，審核重點放在：當時退回的問題有沒有修好、這輪改動的地方有沒有新問題。",
					"另外要填 previousProblemsFixed：依上面「當時退回的問題」的順序，每個問題一筆（problem 照抄該問題，fixed 填這輪有沒有修好），條數要和上面的問題一樣多。",
				].join("\n")
			: "",
		`研究結果：\n${JSON.stringify(research)}`,
		[
			"問題依下列分級寫進對應欄位，只有 fixes 與 questionsForOwner 會擋下通過：",
			"- fixes（阻擋）：會讓行程行不通、違反需求，或官方明明查得到卻沒查的問題，例如排到休館日、撞到午睡時段、官網有公告營業時間卻沒附來源。再研究能解決，項目會退回重查。",
			"- questionsForOwner：只有擁有者能決定、而且答案會推翻安排的事，例如小孩年紀不符合景點的限制。",
			"- assumptions：先照某個假設安排、事後再向擁有者確認也行得通的事，例如「假設飯店在東京站附近」「13:00 前到飯店即可」。",
			"- unobtainable（查不到）：官方本來就沒公告、重查也查不到的資訊，例如公園沒有公告開放時間、旅行日的營業日曆還沒公布。要列出試過哪些來源；會轉成待確認的假設。違反需求的問題不能寫在這裡。",
			"- suggestions（補充建議）：不影響行程可行性、補上會更好的細節，例如補設施價格、補票價級距；會轉成行前待辦。",
			"需求的達成要靠官方沒公布的資訊時（例如園內每段坡道官方沒有逐段公布）：",
			"- 需求本身寫了退路（例如「查不到無階梯路線的路段改搭計程車」），行程照退路安排可行：該需求 check 判 met: true，evidence 寫明依退路；查不到的部分寫進 unobtainable 並列出試過的來源。",
			"- 需求沒寫退路：依同類設施的常見情況推論安排，待確認的部分寫進 unobtainable，check 判 met: true 並在 evidence 註明待確認；不寫進 fixes，也不要求再重查。推論錯了會推翻安排、而且只有擁有者能決定的，仍寫進 questionsForOwner。",
			"- 例外：有資料顯示行程明確違反需求（例如官方資料顯示有階梯且沒有替代路線、排到公休日），仍判 met: false 並寫進 fixes。",
			"- 要求研究員逐段查出官方本來沒公布的細節，不屬於 fixes。",
			"需求文字可以有不同解讀時，照字面與擁有者的原意判斷，不選比較寬鬆的解讀；真的分不清楚時寫進 questionsForOwner，不自行判達成。",
			"需求都達成、而且沒有 fixes 與 questionsForOwner 時要判通過，不要因為還有查不到或補充建議就判不通過。",
			...(baseline
				? [
						focusedFixesRule(rerunReasons.length > 0),
						"研究員這輪換掉或新增的景點、路線算改動，照完整標準審（審核標準與上面 fixes 的完整分級）。",
						"沒改動的地方，其他新發現的問題（例如官方查得到卻沒查、旺季人潮沒算、審核標準的細節）一律寫進 suggestions，不寫進 fixes；「不確定就判不通過」也不適用於這些地方。",
					]
				: []),
		].join("\n"),
	].join("\n\n");
}

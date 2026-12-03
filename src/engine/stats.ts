import { forEachProvenance, type Itinerary } from "../contracts/itinerary.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { ItemOutcome, StopReason } from "./research-review.js";

/** 派出 agent 的歸屬：某項目的一輪研究審核，或一次統整。 */
export type Dispatch =
	| { kind: "round"; itemId: string; agents: number }
	| {
			kind: "integration";
			agents: number;
			succeeded: boolean;
			/** 回傳格式不合格而被請求修正的 agent 數；統整成功時只有這些算浪費。 */
			rejectedAgents: number;
	  };

export interface ItemStats {
	itemId: string;
	status: ItemOutcome["status"];
	reused: boolean;
	/** 與 ItemOutcome 的 rounds 不同，這裡累計統整退回重查的輪。 */
	totalRounds: number;
	passedFirstRound: boolean;
	agents: number;
	wastedAgents: number;
	/** 最後一份審核結果的各級問題條數；從沒拿到合格審核結果時為 null。 */
	issues: IssueCounts | null;
	/** 卡住的項目為什麼停下來，`no-progress` 即提早停；其他狀態為 null。 */
	stopReason: StopReason | null;
}

/** unmetRequirements 是審核員標為未達成的需求條數，其餘欄位是審核結果同名欄位的條數。 */
export type IssueCounts = Record<
	| "unmetRequirements"
	| "fixes"
	| "questionsForOwner"
	| "unobtainable"
	| "suggestions"
	| "assumptions",
	number
>;

export interface PlanStats {
	agents: number;
	wastedAgents: number;
	integrations: number;
	items: ItemStats[];
	/** 沒有產出行程時為 null。 */
	information: InformationCounts | null;
}

export type InformationCounts = Record<
	"verified" | "inferred" | "unconfirmed",
	number
>;

/** 一次規劃中派出的每個 agent 歸屬到哪一輪或哪次統整；沒派出 agent 的輪或統整不留紀錄。 */
export class DispatchLedger {
	private readonly dispatches: Dispatch[] = [];
	private readonly reused = new Set<string>();

	get agents(): number {
		return sum(this.dispatches.map((dispatch) => dispatch.agents));
	}

	record(dispatch: Dispatch): void {
		if (dispatch.agents === 0) this.dispatches.push(dispatch);
		dispatch.agents++;
	}

	markReused(itemIds: string[]): void {
		for (const itemId of itemIds) this.reused.add(itemId);
	}

	/** 項目重新研究後，結果就不再是沿用的。 */
	researching(itemId: string): void {
		this.reused.delete(itemId);
	}

	stats(outcomes: ItemOutcome[], itinerary: Itinerary | null): PlanStats {
		const items = outcomes.map((outcome) => this.itemStats(outcome));
		const integrations = this.dispatches.filter(
			(dispatch) => dispatch.kind === "integration",
		);
		return {
			agents: this.agents,
			wastedAgents:
				sum(items.map((item) => item.wastedAgents)) +
				sum(integrations.map(wastedByIntegration)),
			integrations: integrations.length,
			items,
			information: itinerary && countInformation(itinerary),
		};
	}

	private itemStats(outcome: ItemOutcome): ItemStats {
		const { itemId, status } = outcome;
		const rounds = this.dispatches.filter(
			(dispatch) => dispatch.kind === "round" && dispatch.itemId === itemId,
		);
		const reused = this.reused.has(itemId);
		// 通過的項目採用的是最後一次研究審核迴圈的最後一輪；其餘各輪（含通過後被統整退回的）都白花了
		const adopted = status === "passed" && !reused ? rounds.at(-1) : undefined;
		const agents = sum(rounds.map((round) => round.agents));
		return {
			itemId,
			status,
			reused,
			totalRounds: rounds.length,
			passedFirstRound: adopted !== undefined && rounds.length === 1,
			agents,
			wastedAgents: agents - (adopted?.agents ?? 0),
			issues: countIssues(
				outcome.status === "passed"
					? outcome.verdict
					: outcome.lastAttempt.verdict,
			),
			stopReason: outcome.status === "stuck" ? outcome.stopReason : null,
		};
	}
}

function wastedByIntegration(
	integration: Extract<Dispatch, { kind: "integration" }>,
): number {
	return integration.succeeded
		? integration.rejectedAgents
		: integration.agents;
}

function countIssues(verdict: ReviewVerdict | null): IssueCounts | null {
	if (!verdict) return null;
	return {
		unmetRequirements: verdict.checks.filter((check) => !check.met).length,
		fixes: verdict.fixes.length,
		questionsForOwner: verdict.questionsForOwner.length,
		unobtainable: verdict.unobtainable.length,
		suggestions: verdict.suggestions.length,
		assumptions: verdict.assumptions.length,
	};
}

function countInformation(itinerary: Itinerary): InformationCounts {
	const counts: InformationCounts = {
		verified: 0,
		inferred: 0,
		unconfirmed: 0,
	};
	forEachProvenance(itinerary, ({ status }) => {
		counts[status]++;
	});
	return counts;
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

import { forEachProvenance, type Itinerary } from "../contracts/itinerary.js";
import type { ItemOutcome } from "./research-review.js";

/** 一輪研究審核；agents 由引擎在每次派出 agent 時計數，不採用 agent 自行回報的數字。 */
export interface RoundTally {
	agents: number;
	passed: boolean;
}

export interface ItemStats {
	itemId: string;
	status: ItemOutcome["status"];
	/** 修正假設時沿用上次結果、這次沒有研究；rounds 與 agents 都是 0，不重複計入上次的花費。 */
	reused: boolean;
	/** 這次規劃研究了幾輪，統整退回重查的輪也算在內。 */
	rounds: number;
	/** 這次規劃的第 1 輪就通過審核。 */
	passedFirstRound: boolean;
	agents: number;
	/** 沒通過的那幾輪派出的 agent。 */
	wastedAgents: number;
}

export interface PlanStats {
	agents: number;
	/** 各項目沒通過的那幾輪派出的 agent，加上沒產出行程的統整。 */
	wastedAgents: number;
	/** 派出統整員的次數。 */
	integrations: number;
	items: ItemStats[];
	/** ready 時行程資料中各資訊狀態的筆數；沒有產出行程時為 null。 */
	information: InformationCounts | null;
}

export type InformationCounts = Record<
	"verified" | "inferred" | "unconfirmed",
	number
>;

export interface PlanStatsInput {
	agents: number;
	integrations: number;
	items: ItemOutcome[];
	roundsOf(itemId: string): RoundTally[];
	itinerary: Itinerary | null;
}

export function planStats(input: PlanStatsInput): PlanStats {
	const items = input.items.map((outcome): ItemStats => {
		const rounds = input
			.roundsOf(outcome.itemId)
			.filter((round) => round.agents > 0);
		return {
			itemId: outcome.itemId,
			status: outcome.status,
			reused: outcome.status === "passed" && rounds.length === 0,
			rounds: rounds.length,
			passedFirstRound: rounds[0]?.passed ?? false,
			agents: sum(rounds.map((round) => round.agents)),
			wastedAgents: sum(
				rounds.filter((round) => !round.passed).map((round) => round.agents),
			),
		};
	});
	const failedIntegrations =
		input.integrations - (input.itinerary === null ? 0 : 1);
	return {
		agents: input.agents,
		wastedAgents:
			sum(items.map((item) => item.wastedAgents)) + failedIntegrations,
		integrations: input.integrations,
		items,
		information: input.itinerary && countInformation(input.itinerary),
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

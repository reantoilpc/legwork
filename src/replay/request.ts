import { toWorkflowSchema } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import { findItem } from "../engine/pack-items.js";
import { integrationPrompt } from "../engine/plan.js";
import { type AgentOptions, reviewPrompt } from "../engine/research-review.js";
import { roles } from "../engine/roles.js";
import {
	type IntegrateCase,
	type ReplayCase,
	type ReviewCase,
	reviewTarget,
} from "./case.js";

export interface ReplayRequest {
	prompt: string;
	options: AgentOptions;
}

/**
 * 以目前的引擎與目前的套件重建送給 agent 的提示詞與選項，案例只存輸入資料；
 * 審核是第一輪審核（沒有比對基準與重查原因），統整是第一次統整（沒有上次未解決的問題）。
 * 案例要先通過 semanticProblems 檢查。
 */
export function replayRequest(
	replayCase: ReplayCase,
	pack: PackDefinition,
): ReplayRequest {
	return replayCase.stage === "review"
		? reviewRequest(replayCase, pack)
		: integrateRequest(replayCase, pack);
}

function reviewRequest(
	reviewCase: ReviewCase,
	pack: PackDefinition,
): ReplayRequest {
	const { item, requirements } = reviewTarget(reviewCase, pack);
	const dependencies = (item.dependsOn ?? []).flatMap((id) => {
		const dependencyItem = findItem(pack, id);
		const research = reviewCase.dependencies[id];
		return dependencyItem && research
			? [{ item: dependencyItem, research }]
			: [];
	});
	return {
		prompt: reviewPrompt(
			item,
			requirements,
			reviewCase.research,
			[],
			dependencies,
			null,
		),
		options: {
			label: `回歸審核：${reviewCase.id}`,
			phase: "Review",
			schema: toWorkflowSchema("verdict"),
			...roles.review,
		},
	};
}

function integrateRequest(
	integrateCase: IntegrateCase,
	pack: PackDefinition,
): ReplayRequest {
	return {
		prompt: integrationPrompt(
			{
				requirements: integrateCase.requirements,
				pack,
				now: integrateCase.now,
			},
			integrateCase.items,
			[],
		),
		options: {
			label: `回歸統整：${integrateCase.id}`,
			phase: "Integrate",
			schema: toWorkflowSchema("integration"),
			...roles.integrate,
		},
	};
}

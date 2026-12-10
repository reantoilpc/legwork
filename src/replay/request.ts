import { toWorkflowSchema } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import { findItem } from "../engine/pack-items.js";
import { integrationPrompt } from "../engine/plan.js";
import {
	type AgentOptions,
	applicableRequirements,
	reviewPrompt,
} from "../engine/research-review.js";
import { roles } from "../engine/roles.js";
import type { IntegrateCase, ReplayCase, ReviewCase } from "./case.js";

export interface ReplayRequest {
	prompt: string;
	options: AgentOptions;
}

/**
 * 以目前的引擎與目前的套件重建送給 agent 的提示詞與選項，案例只存輸入資料；
 * 審核是第一輪審核（沒有比對基準與重查原因），統整是第一次統整（沒有上次未解決的問題）。
 * 案例已通過 semanticProblems 檢查，項目與依賴一定存在。
 */
export function replayRequest(
	replayCase: ReplayCase,
	pack: PackDefinition,
): ReplayRequest {
	return replayCase.stage === "review"
		? reviewRequest(replayCase, pack)
		: integrateRequest(replayCase, pack);
}

function reviewRequest(c: ReviewCase, pack: PackDefinition): ReplayRequest {
	const item = findItem(pack, c.itemId);
	if (!item) throw new Error(`套件裡沒有研究項目「${c.itemId}」`);
	const dependencies = (item.dependsOn ?? []).flatMap((id) => {
		const dependencyItem = findItem(pack, id);
		const research = c.dependencies[id];
		return dependencyItem && research
			? [{ item: dependencyItem, research }]
			: [];
	});
	return {
		prompt: reviewPrompt(
			item,
			applicableRequirements(c.requirements, item),
			c.research,
			[],
			dependencies,
			null,
		),
		options: {
			label: `回歸審核：${c.id}`,
			phase: "Review",
			schema: toWorkflowSchema("verdict"),
			...roles.review,
		},
	};
}

function integrateRequest(
	c: IntegrateCase,
	pack: PackDefinition,
): ReplayRequest {
	return {
		prompt: integrationPrompt(
			{ requirements: c.requirements, pack, now: c.now },
			c.items,
			[],
		),
		options: {
			label: `回歸統整：${c.id}`,
			phase: "Integrate",
			schema: toWorkflowSchema("integration"),
			...roles.integrate,
		},
	};
}

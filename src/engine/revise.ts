import type { PlanAssumption } from "../contracts/assumption.js";
import { duplicateMessage } from "../contracts/common.js";
import type { ContractIssue } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type {
	Requirement,
	RequirementList,
} from "../contracts/requirements.js";
import type {
	ItemOutcome,
	PassedItem,
	ResearchTarget,
} from "./research-review.js";

export interface AssumptionCorrection {
	assumptionId: string;
	correction: string;
}

/** 擁有者看過上次 ready 的假設後要求更正；只重跑受影響的項目，其餘沿用上次結果。 */
export interface Revision {
	previous: { items: PassedItem[]; assumptions: PlanAssumption[] };
	corrections: AssumptionCorrection[];
}

/** 路徑以 `revise` 為根，例如 `revise.corrections.0.assumptionId`。 */
export function revisionIssues(
	pack: PackDefinition,
	revision: Revision,
): ContractIssue[] {
	const issues: ContractIssue[] = [];
	const itemIds = new Set(pack.items.map((item) => item.id));
	if (revision.corrections.length === 0) {
		issues.push({ path: "revise.corrections", message: "至少要有一筆更正" });
	}
	const { assumptions } = revision.previous;
	const seen = new Set<string>();
	assumptions.forEach(({ id }, a) => {
		if (seen.has(id)) {
			issues.push({
				path: `revise.previous.assumptions.${a}.id`,
				message: duplicateMessage("假設")(id),
			});
		}
		seen.add(id);
	});
	revision.corrections.forEach(({ assumptionId }, index) => {
		const a = assumptions.findIndex(({ id }) => id === assumptionId);
		if (a === -1) {
			issues.push({
				path: `revise.corrections.${index}.assumptionId`,
				message: `上次結果沒有假設「${assumptionId}」`,
			});
		} else if (assumptions[a]?.affects.length === 0) {
			issues.push({
				path: `revise.previous.assumptions.${a}.affects`,
				message: `被更正的假設「${assumptionId}」沒有影響任何研究項目，無法重跑`,
			});
		}
	});
	revision.previous.assumptions.forEach(({ affects }, a) => {
		affects.forEach((itemId, i) => {
			if (!itemIds.has(itemId)) {
				issues.push({
					path: `revise.previous.assumptions.${a}.affects.${i}`,
					message: `套件沒有研究項目「${itemId}」`,
				});
			}
		});
	});
	const previousIds = new Set(revision.previous.items.map((i) => i.itemId));
	const missing = pack.items.filter((item) => !previousIds.has(item.id));
	if (missing.length > 0) {
		issues.push({
			path: "revise.previous.items",
			message: `缺少這些研究項目的上次結果：${missing.map((item) => item.id).join("、")}`,
		});
	}
	return issues;
}

export function assertValidRevision(
	pack: PackDefinition,
	revision: Revision,
): void {
	const issues = revisionIssues(pack, revision);
	if (issues.length > 0) {
		throw new Error(
			`修正假設的輸入不合格：\n${issues.map((i) => `- ${i.path}：${i.message}`).join("\n")}`,
		);
	}
}

interface CorrectionRule {
	requirement: Requirement;
	/** 給重跑的研究員看的更正說明。 */
	problem: string;
}

/** 每筆更正轉成一條只套用在受影響項目的需求，讓研究員、審核員與統整員都不會再提出同一個假設。 */
function correctionRules(
	requirements: RequirementList,
	revision: Revision,
): CorrectionRule[] {
	const used = new Set(requirements.requirements.map(({ id }) => id));
	let next = 1;
	const freshId = () => {
		while (used.has(`owner-correction-${next}`)) next++;
		const id = `owner-correction-${next}`;
		used.add(id);
		return id;
	};
	// revisionIssues 已保證假設編號不重複，且每筆更正恰好對到一條有 affects 的假設
	return revision.corrections.flatMap(({ assumptionId, correction }) =>
		revision.previous.assumptions
			.filter(({ id }) => id === assumptionId)
			.map(({ text, affects }) => ({
				requirement: {
					id: freshId(),
					text: `擁有者已確認：先前假設「${text}」不正確，實際是：${correction}`,
					appliesTo: affects,
				},
				problem: `擁有者更正了假設「${text}」：${correction}`,
			})),
	);
}

export interface RevisionPlan {
	requirements: RequirementList;
	targets: ResearchTarget[];
	/** 依 pack 項目順序，把重跑結果放回上次結果的對應位置；reused 是沿用上次結果的項目。 */
	merge(rerun: ItemOutcome[]): { items: ItemOutcome[]; reused: string[] };
}

export function planRevision(
	pack: PackDefinition,
	requirements: RequirementList,
	revision: Revision,
): RevisionPlan {
	const rules = correctionRules(requirements, revision);
	const targets = pack.items.flatMap((item): ResearchTarget[] => {
		const problems = rules
			.filter(({ requirement }) => requirement.appliesTo.includes(item.id))
			.map(({ problem }) => problem);
		const previous = revision.previous.items.find(
			({ itemId }) => itemId === item.id,
		);
		if (problems.length === 0 || !previous) return [];
		return [{ item, problems, prior: previous.research }];
	});
	return {
		requirements: {
			...requirements,
			requirements: [
				...requirements.requirements,
				...rules.map(({ requirement }) => requirement),
			],
		},
		targets,
		merge: (rerun) => mergeRerun(pack, revision.previous.items, rerun),
	};
}

/** 依 pack 項目順序，有重跑結果就用重跑的，否則沿用上次通過的結果。 */
export function mergeRerun(
	pack: PackDefinition,
	previousItems: PassedItem[],
	rerun: ItemOutcome[],
): { items: ItemOutcome[]; reused: string[] } {
	const reused: string[] = [];
	const items = pack.items.flatMap((item): ItemOutcome[] => {
		const fresh = rerun.find(({ itemId }) => itemId === item.id);
		if (fresh) return [fresh];
		const previous = previousItems.find(({ itemId }) => itemId === item.id);
		if (!previous) return [];
		reused.push(item.id);
		return [previous];
	});
	return { items, reused };
}

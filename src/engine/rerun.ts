import { duplicateMessage } from "../contracts/common.js";
import { type ContractIssue, formatIssueList } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import { withDependents } from "./dependencies.js";
import type {
	ItemOutcome,
	PassedItem,
	ResearchTarget,
} from "./research-review.js";

/** 只重跑部分項目、其餘沿用上次通過結果的計畫；修正假設、接續卡住的規劃與統整退回重查共用。 */
export interface RerunPlan {
	targets: ResearchTarget[];
	/** 上次全部通過的項目；重跑項目依賴、但不重跑的項目，其結果取自這裡給被依賴者看。 */
	previous: PassedItem[];
	/** 依 pack 項目順序，把重跑結果放回上次結果的對應位置；reused 是沿用上次結果的項目。 */
	merge(rerun: ItemOutcome[]): { items: ItemOutcome[]; reused: string[] };
}

/** 依賴重跑項目的項目要連帶重跑，所以 targets 以 withDependents 展開後才放進計畫。 */
export function planRerun(
	pack: PackDefinition,
	targets: ResearchTarget[],
	previous: PassedItem[],
): RerunPlan {
	return {
		targets: withDependents(pack, targets, previous),
		previous,
		merge: (rerun) => mergeRerun(pack, previous, rerun),
	};
}

/** 依 pack 項目順序，有重跑結果就用重跑的，否則沿用上次通過的結果。 */
function mergeRerun(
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

/** 上次通過的項目都要是套件中的項目，且不重複；path 例如 `resume.items`。 */
export function passedItemIssues(
	pack: PackDefinition,
	items: PassedItem[],
	path: string,
): ContractIssue[] {
	const itemIds = new Set(pack.items.map((item) => item.id));
	const seen = new Set<string>();
	return items.flatMap(({ itemId }, index): ContractIssue[] => {
		const itemPath = `${path}.${index}.itemId`;
		const duplicate = seen.has(itemId);
		seen.add(itemId);
		if (!itemIds.has(itemId)) {
			return [{ path: itemPath, message: `套件沒有研究項目「${itemId}」` }];
		}
		if (duplicate) {
			return [
				{ path: itemPath, message: duplicateMessage("研究項目")(itemId) },
			];
		}
		return [];
	});
}

/** what 例如「接續規劃」，丟出的錯誤一次列出全部問題。 */
export function assertNoIssues(what: string, issues: ContractIssue[]): void {
	if (issues.length > 0) {
		throw new Error(`${what}的輸入不合格：\n${formatIssueList(issues)}`);
	}
}

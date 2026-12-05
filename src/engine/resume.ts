import type { ContractIssue } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type {
	Requirement,
	RequirementList,
} from "../contracts/requirements.js";
import { withDependents } from "./dependencies.js";
import {
	assertNoIssues,
	mergeRerun,
	passedItemIssues,
	type RerunPlan,
} from "./rerun.js";
import {
	freshTarget,
	type PassedItem,
	type ResearchTarget,
} from "./research-review.js";

/** 擁有者回答卡住的問題後接續上次的規劃；上次通過的項目沒受影響就沿用。 */
export interface Resume {
	/** 上次規劃用的需求清單，用來找出這次改了哪些需求。 */
	requirements: RequirementList;
	/** 上次規劃結果中通過的項目。 */
	items: PassedItem[];
}

/** 研究時間距今超過 14 天、因此整份重新規劃的沿用項目。 */
export interface StaleItem {
	itemId: string;
	researchedAt: string;
}

/** 結果中說明這次是否沿用上次的項目；過期時整份重新規劃。 */
export type ResumeReport =
	| { status: "resumed"; rerun: string[] }
	| { status: "expired"; stale: StaleItem[] };

/** plan 為 null 表示整份重新規劃。 */
export interface ResumePlan {
	report: ResumeReport;
	plan: RerunPlan | null;
}

/** 擁有者 2026-12-03 確認（#66）；出發前 7 天另有自動複查（#37）。 */
const maxAgeDays = 14;
const dayMs = 24 * 60 * 60 * 1000;

/** 路徑以 `resume` 為根，例如 `resume.items.0.itemId`。 */
export function resumeIssues(
	pack: PackDefinition,
	now: string,
	resume: Resume,
): ContractIssue[] {
	const issues = passedItemIssues(pack, resume.items, "resume.items");
	resume.items.forEach(({ researchedAt }, index) => {
		if (ageMs(researchedAt, now) < 0) {
			issues.push({
				path: `resume.items.${index}.researchedAt`,
				message: `研究時間 ${researchedAt} 晚於現在時間 ${now}`,
			});
		}
	});
	return issues;
}

export function assertValidResume(
	pack: PackDefinition,
	now: string,
	resume: Resume,
): void {
	assertNoIssues("接續規劃", resumeIssues(pack, now, resume));
}

/**
 * 重跑上次沒通過的項目，以及受需求新增或修改影響的已通過項目；其餘沿用。
 * 刪除的需求不重跑：上次的結果仍符合剩下的需求，統整時會再對全部需求檢查一次。
 * 要沿用的項目只要有一個研究時間距今超過 14 天就整份重新規劃，避免一份行程混用新舊資料。
 */
export function planResume(
	pack: PackDefinition,
	requirements: RequirementList,
	resume: Resume,
	now: string,
): ResumePlan {
	const changed = changedRequirements(resume.requirements, requirements);
	const changedTargets = pack.items.flatMap((item): ResearchTarget[] => {
		const previous = resume.items.find(({ itemId }) => itemId === item.id);
		if (!previous) return [freshTarget(item)];
		const affecting = changed.filter(
			({ appliesTo }) => appliesTo.includes("*") || appliesTo.includes(item.id),
		);
		if (affecting.length === 0) return [];
		return [
			{
				item,
				problems: affecting.map(
					({ id, text }) => `需求有變更：[${id}] ${text}`,
				),
				prior: previous.research,
			},
		];
	});
	const targets = withDependents(pack, changedTargets, resume.items);
	const rerun = new Set(targets.map(({ item }) => item.id));
	const stale = pack.items.flatMap((item): StaleItem[] => {
		const previous = resume.items.find(({ itemId }) => itemId === item.id);
		if (!previous || rerun.has(item.id)) return [];
		if (ageMs(previous.researchedAt, now) <= maxAgeDays * dayMs) return [];
		return [{ itemId: item.id, researchedAt: previous.researchedAt }];
	});
	if (stale.length > 0) {
		return { report: { status: "expired", stale }, plan: null };
	}
	return {
		report: { status: "resumed", rerun: [...rerun] },
		plan: {
			targets,
			settled: resume.items,
			merge: (results) => mergeRerun(pack, resume.items, results),
		},
	};
}

/** 這次新增，或文字、適用項目與上次不同的需求；適用項目只換順序不算。 */
function changedRequirements(
	previous: RequirementList,
	current: RequirementList,
): Requirement[] {
	const before = new Map(previous.requirements.map((r) => [r.id, r]));
	const appliesToKey = ({ appliesTo }: Requirement) =>
		[...appliesTo].sort().join("\n");
	return current.requirements.filter((requirement) => {
		const old = before.get(requirement.id);
		return (
			!old ||
			old.text !== requirement.text ||
			appliesToKey(old) !== appliesToKey(requirement)
		);
	});
}

/** Workflow 不能讀時鐘，只能拿輸入的兩個時間相減。 */
function ageMs(since: string, now: string): number {
	return new Date(now).getTime() - new Date(since).getTime();
}

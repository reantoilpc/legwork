import { duplicateMessage } from "../contracts/common.js";
import type { ContractIssue } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type {
	Requirement,
	RequirementList,
} from "../contracts/requirements.js";
import type { PassedItem, ResearchTarget } from "./research-review.js";
import { mergeRerun, type RevisionPlan } from "./revise.js";

/** 擁有者回答卡住的問題後接續上次的規劃；上次通過的項目沒受影響就沿用。 */
export interface Resume {
	/** 上次規劃的 now。 */
	plannedAt: string;
	/** 上次規劃用的需求清單，用來找出這次改了哪些需求。 */
	requirements: RequirementList;
	/** 上次規劃結果中通過的項目。 */
	items: PassedItem[];
}

/** 結果中說明這次是否沿用上次的項目；過期時整份重新規劃。 */
export type ResumeReport =
	| { status: "resumed"; rerun: string[] }
	| { status: "expired"; previousPlannedAt: string };

/** 擁有者 2026-12-03 確認（#66）；出發前 7 天另有自動複查（#37）。 */
const maxAgeDays = 14;
const dayMs = 24 * 60 * 60 * 1000;

/** 路徑以 `resume` 為根，例如 `resume.items.0.itemId`。revising 為同時帶了 `revise`。 */
export function resumeIssues(
	pack: PackDefinition,
	now: string,
	resume: Resume,
	revising: boolean,
): ContractIssue[] {
	const issues: ContractIssue[] = [];
	if (revising) {
		issues.push({
			path: "resume",
			message:
				"不能與 revise 同時使用：先接續卡住的規劃，拿到 ready 結果後再修正假設",
		});
	}
	if (ageMs(resume.plannedAt, now) < 0) {
		issues.push({
			path: "resume.plannedAt",
			message: `上次規劃時間 ${resume.plannedAt} 晚於現在時間 ${now}`,
		});
	}
	const itemIds = new Set(pack.items.map((item) => item.id));
	const seen = new Set<string>();
	resume.items.forEach(({ itemId }, index) => {
		const path = `resume.items.${index}.itemId`;
		if (!itemIds.has(itemId)) {
			issues.push({ path, message: `套件沒有研究項目「${itemId}」` });
		} else if (seen.has(itemId)) {
			issues.push({ path, message: duplicateMessage("研究項目")(itemId) });
		}
		seen.add(itemId);
	});
	return issues;
}

export function assertValidResume(
	pack: PackDefinition,
	now: string,
	resume: Resume,
	revising: boolean,
): void {
	const issues = resumeIssues(pack, now, resume, revising);
	if (issues.length > 0) {
		throw new Error(
			`接續規劃的輸入不合格：\n${issues.map((i) => `- ${i.path}：${i.message}`).join("\n")}`,
		);
	}
}

export interface ResumePlan extends Omit<RevisionPlan, "requirements"> {
	report: ResumeReport;
}

/**
 * 重跑上次沒通過的項目，以及受需求新增或修改影響的已通過項目；其餘沿用。
 * 刪除的需求不重跑：上次的結果仍符合剩下的需求，統整時會再對全部需求檢查一次。
 */
export function planResume(
	pack: PackDefinition,
	requirements: RequirementList,
	resume: Resume,
	now: string,
): ResumePlan {
	if (ageMs(resume.plannedAt, now) > maxAgeDays * dayMs) {
		return {
			targets: pack.items.map((item) => ({ item, problems: [], prior: null })),
			report: { status: "expired", previousPlannedAt: resume.plannedAt },
			merge: (rerun) => ({ items: rerun, reused: [] }),
		};
	}
	const changed = changedRequirements(resume.requirements, requirements);
	const targets = pack.items.flatMap((item): ResearchTarget[] => {
		const previous = resume.items.find(({ itemId }) => itemId === item.id);
		if (!previous) return [{ item, problems: [], prior: null }];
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
	return {
		targets,
		report: {
			status: "resumed",
			rerun: targets.map(({ item }) => item.id),
		},
		merge: (rerun) => mergeRerun(pack, resume.items, rerun),
	};
}

/** 這次新增，或文字、適用項目與上次不同的需求。 */
function changedRequirements(
	previous: RequirementList,
	current: RequirementList,
): Requirement[] {
	const before = new Map(previous.requirements.map((r) => [r.id, r]));
	return current.requirements.filter((requirement) => {
		const old = before.get(requirement.id);
		return (
			!old ||
			old.text !== requirement.text ||
			old.appliesTo.join("\n") !== requirement.appliesTo.join("\n")
		);
	});
}

/** Workflow 不能讀時鐘，只能拿輸入的兩個時間相減。 */
function ageMs(plannedAt: string, now: string): number {
	return new Date(now).getTime() - new Date(plannedAt).getTime();
}

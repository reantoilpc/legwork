import { formatIssueList, validate } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import { findItem } from "../engine/pack-items.js";
import {
	applicableRequirements,
	unmetRequirements,
	validateVerdict,
} from "../engine/research-review.js";
import {
	type Expectation,
	type IntegrateExpectation,
	manualNotes,
	type ReplayCase,
	type ReviewCase,
	type ReviewExpectation,
	type verdictTextFields,
} from "./case.js";

export type Judgement =
	| {
			status: "judged";
			/** 沒有達成的預期結果，每條附簡短原因。 */
			failures: string[];
			/** manual 預期結果的備註；程式不判定，要人看原始輸出。 */
			manual: string[];
	  }
	| { status: "invalid-format"; reason: string };

/** 以程式判定 agent 的原始輸出是否達成案例的預期結果；格式不合格時不判定。 */
export function judgeRun(
	replayCase: ReplayCase,
	pack: PackDefinition,
	raw: unknown,
): Judgement {
	if (replayCase.stage === "review") {
		const reviewed = validateVerdict(raw);
		if (!reviewed.ok) {
			return {
				status: "invalid-format",
				reason: `審核員沒有回傳符合格式的審核結果：\n${formatIssueList(reviewed.issues)}`,
			};
		}
		return judged(replayCase.expectations, (expectation) =>
			checkReview(replayCase, pack, reviewed.value, expectation),
		);
	}
	const integrated = validate("integration", raw);
	if (!integrated.ok) {
		return {
			status: "invalid-format",
			reason: `統整員沒有回傳符合格式的統整結果：\n${formatIssueList(integrated.issues)}`,
		};
	}
	return judged(replayCase.expectations, (expectation) =>
		checkIntegration(integrated.value, expectation),
	);
}

type Checkable<E extends Expectation> = Exclude<E, { kind: "manual" }>;

/** manual 以外的預期結果逐條交給 check；回傳 null 表示達成。 */
function judged<E extends Expectation>(
	expectations: E[],
	check: (expectation: Checkable<E>) => string | null,
): Judgement {
	return {
		status: "judged",
		failures: expectations.flatMap((expectation) => {
			if (expectation.kind === "manual") return [];
			const reason = check(expectation as Checkable<E>);
			return reason === null
				? []
				: [`${expectationLabel(expectation)}：${reason}`];
		}),
		manual: manualNotes(expectations),
	};
}

function expectationLabel(expectation: Expectation): string {
	switch (expectation.kind) {
		case "outcome":
			return `outcome（預期${expectation.expected === "passed" ? "通過" : "退回"}）`;
		case "check":
			return `check（${expectation.requirementId} 預期 met: ${expectation.met}）`;
		case "mentions":
		case "notMentions":
			return `${expectation.kind}（${expectation.fields.join("、")}：${expectation.anyOf.join("、")}）`;
		case "gap":
			return `gap（${expectation.itemId}${expectation.anyOf ? `：${expectation.anyOf.join("、")}` : ""}）`;
		case "noGap":
			return `noGap（${expectation.itemId}）`;
		case "manual":
			return `manual（${expectation.note}）`;
	}
}

/** 回傳 null 表示達成，否則是簡短的不符原因。 */
function checkReview(
	c: ReviewCase,
	pack: PackDefinition,
	verdict: ReviewVerdict,
	expectation: Checkable<ReviewExpectation>,
): string | null {
	switch (expectation.kind) {
		case "outcome": {
			const item = findItem(pack, c.itemId);
			const requirements = item
				? applicableRequirements(c.requirements, item)
				: [];
			const unmet = unmetRequirements(verdict, requirements);
			// 與引擎相同：審核員自稱通過還不夠，每條適用需求都要有符合的逐條檢查
			const passed = verdict.pass && unmet.length === 0;
			if (passed === (expectation.expected === "passed")) return null;
			return passed
				? "實際通過"
				: `實際退回（pass: ${verdict.pass}，未達成的需求：${unmet.map((r) => r.id).join("、") || "無"}）`;
		}
		case "check": {
			const found = verdict.checks.find(
				(check) => check.requirementId === expectation.requirementId,
			);
			if (!found) return "審核結果沒有這條需求的逐條檢查";
			return found.met === expectation.met ? null : `實際 met: ${found.met}`;
		}
		case "mentions": {
			const texts = fieldTexts(verdict, expectation.fields);
			return texts.some((text) => containsAny(text, expectation.anyOf))
				? null
				: "指定欄位沒有任何一條提到";
		}
		case "notMentions": {
			const hit = fieldTexts(verdict, expectation.fields).find((text) =>
				containsAny(text, expectation.anyOf),
			);
			return hit === undefined ? null : `不該提到卻提到：${hit.slice(0, 40)}`;
		}
	}
}

function checkIntegration(
	result: IntegrationResult,
	expectation: Checkable<IntegrateExpectation>,
): string | null {
	switch (expectation.kind) {
		case "gap": {
			const own = result.gaps.filter(
				(gap) => gap.itemId === expectation.itemId,
			);
			if (own.length === 0) return "沒有這個項目的缺漏";
			const { anyOf } = expectation;
			return !anyOf || own.some((gap) => containsAny(gap.problem, anyOf))
				? null
				: "這個項目有缺漏，但問題沒有提到指定的關鍵字";
		}
		case "noGap":
			return result.gaps.some((gap) => gap.itemId === expectation.itemId)
				? "這個項目卻有缺漏"
				: null;
	}
}

function fieldTexts(
	verdict: ReviewVerdict,
	fields: (typeof verdictTextFields)[number][],
): string[] {
	return fields.flatMap((field) => verdict[field]);
}

function containsAny(text: string, keywords: string[]): boolean {
	const lowered = text.toLowerCase();
	return keywords.some((keyword) => lowered.includes(keyword.toLowerCase()));
}

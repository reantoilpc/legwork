import { describe, expect, it } from "vitest";
import {
	checkCaseFiles,
	parseReplayCase,
	type ReplayCase,
	semanticProblems,
} from "./case.js";
import {
	integrateCase as baseIntegrateCase,
	reviewCase as baseReviewCase,
	pack,
	research,
} from "./testing.js";

const reviewCase = {
	...baseReviewCase,
	expectations: [
		{ kind: "outcome", expected: "rejected" },
		{ kind: "check", requirementId: "rain-backup", met: false },
		{ kind: "mentions", fields: ["fixes"], anyOf: ["歇業"] },
		{ kind: "notMentions", fields: ["suggestions"], anyOf: ["預約"] },
		{ kind: "manual", note: "讀 fixes 的措辭" },
	],
};

const [passedItem] = baseIntegrateCase.items;
const integrateCase = {
	...baseIntegrateCase,
	expectations: [
		{ kind: "gap", itemId: "sights", anyOf: ["歇業"] },
		{ kind: "noGap", itemId: "transport" },
		{ kind: "manual", note: "看 note" },
	],
};

function parsed(raw: unknown): ReplayCase {
	const result = parseReplayCase(raw);
	if (!result.ok) throw new Error(result.problems.join("\n"));
	return result.value;
}

describe("回歸案例契約", () => {
	it("接受審核案例與統整案例", () => {
		expect(parseReplayCase(reviewCase).ok).toBe(true);
		expect(parseReplayCase(integrateCase).ok).toBe(true);
	});

	it("沒有任何預期結果時不合格", () => {
		const result = parseReplayCase({ ...reviewCase, expectations: [] });

		expect(result.ok).toBe(false);
	});

	it("預期結果種類與階段不符時不合格", () => {
		const gapInReview = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "gap", itemId: "sights" }],
		});
		const outcomeInIntegrate = parseReplayCase({
			...integrateCase,
			expectations: [{ kind: "outcome", expected: "passed" }],
		});

		expect(gapInReview.ok).toBe(false);
		expect(outcomeInIntegrate.ok).toBe(false);
	});

	it("mentions 的 fields 只能是審核結果裡的字串陣列欄位，anyOf 至少一個字串", () => {
		const badField = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "mentions", fields: ["pass"], anyOf: ["x"] }],
		});
		const emptyAnyOf = parseReplayCase({
			...reviewCase,
			expectations: [{ kind: "mentions", fields: ["fixes"], anyOf: [] }],
		});

		expect(badField.ok).toBe(false);
		expect(emptyAnyOf.ok).toBe(false);
	});

	it("多出的欄位不合格", () => {
		const result = parseReplayCase({ ...reviewCase, extra: 1 });

		expect(result).toMatchObject({ ok: false });
		expect(result.ok ? [] : result.problems).toEqual([
			"extra：格式中沒有這個欄位",
		]);
	});

	it("不合格時指出欄位路徑", () => {
		const result = parseReplayCase({ ...reviewCase, itemId: "BAD ID" });

		expect(result).toMatchObject({ ok: false });
		expect(result.ok ? [] : result.problems.join("\n")).toContain("itemId");
	});
});

describe("回歸案例對照目前的套件", () => {
	it("合格的案例沒有問題", () => {
		expect(semanticProblems(parsed(reviewCase), pack)).toEqual([]);
		expect(semanticProblems(parsed(integrateCase), pack)).toEqual([]);
	});

	it("審核的項目不在套件裡", () => {
		const problems = semanticProblems(
			parsed({ ...reviewCase, itemId: "hotels" }),
			pack,
		);

		expect(problems.join("\n")).toContain("hotels");
	});

	it("dependencies 必須剛好是這個項目目前依賴的項目", () => {
		const missing = semanticProblems(
			parsed({ ...reviewCase, itemId: "transport" }),
			pack,
		);
		const extra = semanticProblems(
			parsed({ ...reviewCase, dependencies: { sights: research } }),
			pack,
		);

		expect(missing.join("\n")).toContain("sights");
		expect(extra.join("\n")).toContain("sights");
	});

	it("check 的需求編號要存在而且適用於這個項目", () => {
		const unknown = semanticProblems(
			parsed({
				...reviewCase,
				expectations: [{ kind: "check", requirementId: "nope", met: true }],
			}),
			pack,
		);
		const notApplicable = semanticProblems(
			parsed({
				...reviewCase,
				itemId: "transport",
				dependencies: { sights: research },
				expectations: [
					{ kind: "check", requirementId: "rain-backup", met: true },
				],
			}),
			pack,
		);

		expect(unknown.join("\n")).toContain("nope");
		expect(notApplicable.join("\n")).toContain("rain-backup");
	});

	it("統整案例的項目要剛好是套件的全部項目", () => {
		const missing = semanticProblems(
			parsed({ ...integrateCase, items: [passedItem] }),
			pack,
		);
		const unknown = semanticProblems(
			parsed({
				...integrateCase,
				items: [...integrateCase.items, { ...passedItem, itemId: "hotels" }],
			}),
			pack,
		);

		expect(missing.join("\n")).toContain("transport");
		expect(unknown.join("\n")).toContain("hotels");
	});

	it("gap 與 noGap 的項目要在套件裡（引擎只退回套件的項目，「*」不會被退回）", () => {
		const problems = semanticProblems(
			parsed({
				...integrateCase,
				expectations: [
					{ kind: "gap", itemId: "hotels" },
					{ kind: "noGap", itemId: "*" },
				],
			}),
			pack,
		);

		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain("hotels");
		expect(problems[1]).toContain("*");
	});
});

describe("案例檔", () => {
	it("案例 id 必須與檔名相同，並一次列出所有問題", () => {
		const checked = checkCaseFiles(
			{ "closed-backup": reviewCase, other: reviewCase, broken: { id: "x" } },
			pack,
		);
		const problems = checked.ok ? [] : checked.problems;

		expect(problems.some((p) => p.startsWith("other："))).toBe(true);
		expect(problems.some((p) => p.startsWith("broken："))).toBe(true);
		expect(problems.some((p) => p.startsWith("closed-backup："))).toBe(false);
	});
});

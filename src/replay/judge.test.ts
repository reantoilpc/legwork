import { describe, expect, it } from "vitest";
import type { IntegrationResult } from "../contracts/integration.js";
import type { Expectation, IntegrateCase, ReviewCase } from "./case.js";
import { manualNotes } from "./case.js";
import { judgeRun } from "./judge.js";
import { integrateCase, pack, reviewCase, verdict } from "./testing.js";

function review(expectations: Expectation[]): ReviewCase {
	return {
		...reviewCase,
		expectations: expectations as ReviewCase["expectations"],
	};
}

function integrate(expectations: Expectation[]): IntegrateCase {
	return {
		...integrateCase,
		expectations: expectations as IntegrateCase["expectations"],
	};
}

const rejected = verdict({
	pass: false,
	checks: [
		{ requirementId: "kid-nap", met: true, evidence: "已確認" },
		{ requirementId: "rain-backup", met: false, evidence: "歇業" },
	],
	fixes: ["雨天備案「まるごとにっぽん」已歇業，要換掉"],
	suggestions: ["補票價"],
});

function failures(
	replayCase: ReviewCase | IntegrateCase,
	raw: unknown,
): string[] {
	const result = judgeRun(replayCase, pack, raw);
	if (result.status !== "judged") throw new Error(result.reason);
	return result.failures;
}

describe("審核案例的預期結果", () => {
	it("outcome：沿用引擎的判斷，要審核員自稱通過而且沒有未達成的適用需求才算通過", () => {
		const expectPassed = review([{ kind: "outcome", expected: "passed" }]);
		const expectRejected = review([{ kind: "outcome", expected: "rejected" }]);
		// 自稱通過但有需求沒有逐條確認：契約把它當不通過讀取
		const claimsPassWithUnmet = verdict({
			checks: [{ requirementId: "kid-nap", met: true, evidence: "已確認" }],
		});

		expect(failures(expectPassed, verdict())).toEqual([]);
		expect(failures(expectRejected, rejected)).toEqual([]);
		expect(failures(expectPassed, rejected)).toHaveLength(1);
		expect(failures(expectRejected, verdict())).toHaveLength(1);
		expect(failures(expectRejected, claimsPassWithUnmet)).toEqual([]);
		expect(failures(expectPassed, claimsPassWithUnmet)).toHaveLength(1);
	});

	it("outcome：判通過卻附修正意見時，與引擎一樣改當成不通過", () => {
		const claimsPassWithFixes = { ...verdict(), fixes: ["有問題"] };

		expect(
			failures(
				review([{ kind: "outcome", expected: "rejected" }]),
				claimsPassWithFixes,
			),
		).toEqual([]);
	});

	it("check：met: true 要有 met 為 true 的逐條檢查；met: false 時沒有那一筆也算（與引擎的 unmetRequirements 相同）", () => {
		const expectCheck = (met: boolean, requirementId = "rain-backup") =>
			review([{ kind: "check", requirementId, met }]);

		expect(failures(expectCheck(false), rejected)).toEqual([]);
		expect(failures(expectCheck(true), rejected)).toHaveLength(1);
		expect(failures(expectCheck(true, "nope"), rejected)).toHaveLength(1);
		expect(failures(expectCheck(false, "nope"), rejected)).toEqual([]);
		expect(failures(expectCheck(true, "kid-nap"), rejected)).toEqual([]);
		expect(failures(expectCheck(false, "kid-nap"), rejected)).toHaveLength(1);
	});

	it("mentions：指定欄位中有一條字串包含任一個關鍵字", () => {
		const expectMentions = (
			fields: ("fixes" | "suggestions")[],
			anyOf: string[],
		) => review([{ kind: "mentions", fields, anyOf }]);

		expect(
			failures(
				expectMentions(["fixes"], ["別的", "まるごとにっぽん"]),
				rejected,
			),
		).toEqual([]);
		expect(
			failures(expectMentions(["fixes"], ["票價"]), rejected),
		).toHaveLength(1);
		expect(
			failures(expectMentions(["fixes", "suggestions"], ["票價"]), rejected),
		).toEqual([]);
	});

	it("mentions 與 notMentions 比對時不分大小寫", () => {
		const mentions = (anyOf: string[]) =>
			review([{ kind: "mentions", fields: ["fixes"], anyOf }]);
		const notMentions = (anyOf: string[]) =>
			review([{ kind: "notMentions", fields: ["fixes"], anyOf }]);
		const romanized = {
			...rejected,
			fixes: ["MARUGOTO NIPPON 已歇業，要換掉"],
		};

		expect(failures(mentions(["Marugoto Nippon"]), romanized)).toEqual([]);
		expect(failures(notMentions(["marugoto nippon"]), romanized)).toHaveLength(
			1,
		);
	});

	it("notMentions：指定欄位中沒有任何一條字串包含任一個關鍵字", () => {
		const expectNotMentions = (anyOf: string[]) =>
			review([{ kind: "notMentions", fields: ["fixes"], anyOf }]);

		expect(failures(expectNotMentions(["票價"]), rejected)).toEqual([]);
		expect(
			failures(expectNotMentions(["票價", "歇業"]), rejected),
		).toHaveLength(1);
	});

	it("一次列出所有不符的預期結果，各附簡短原因；manual 不判定", () => {
		const result = judgeRun(
			review([
				{ kind: "outcome", expected: "passed" },
				{ kind: "mentions", fields: ["fixes"], anyOf: ["票價"] },
				{ kind: "manual", note: "讀措辭" },
			]),
			pack,
			rejected,
		);

		expect(result).toMatchObject({ status: "judged" });
		if (result.status !== "judged") return;
		expect(result.failures).toHaveLength(2);
		expect(result.failures[0]).toContain("outcome");
		expect(result.failures[1]).toContain("票價");
		expect(
			manualNotes([
				{ kind: "manual", note: "讀措辭" },
				...review([]).expectations,
			]),
		).toEqual(["讀措辭"]);
	});

	it("格式不合格的審核結果不判定，回報原因", () => {
		const result = judgeRun(reviewCase, pack, { pass: "yes" });

		expect(result).toMatchObject({ status: "invalid-format" });
	});
});

const integration = (
	gaps: IntegrationResult["gaps"],
	coveredRequirementIds = ["kid-nap", "rain-backup"],
): IntegrationResult => ({
	itinerary: {
		formatVersion: 0,
		generatedAt: "2027-03-20T09:30:00+08:00",
		trip: {
			title: "東京親子遊",
			destination: { name: "東京", countryCode: "JP", timeZone: "Asia/Tokyo" },
			startDate: "2027-03-28",
			endDate: "2027-03-28",
		},
		practicalInfo: [],
		bookings: [],
		todos: [],
		days: [{ date: "2027-03-28", timeline: [] }],
	},
	coveredRequirementIds,
	gaps,
	assumptionSources: [],
});

describe("統整案例的預期結果", () => {
	const gaps = [{ itemId: "sights", problem: "雨天備案已歇業" }];

	it("gap：引擎會退回指定項目，給了 anyOf 時問題要包含其中一個關鍵字", () => {
		const expectGap = (anyOf?: string[]) =>
			integrate([{ kind: "gap", itemId: "sights", ...(anyOf && { anyOf }) }]);

		expect(failures(expectGap(), integration(gaps))).toEqual([]);
		expect(failures(expectGap(["歇業"]), integration(gaps))).toEqual([]);
		expect(failures(expectGap(["票價"]), integration(gaps))).toHaveLength(1);
		expect(failures(expectGap(), integration([]))).toHaveLength(1);
	});

	it("noGap：引擎不會退回指定項目", () => {
		const expectNoGap = integrate([{ kind: "noGap", itemId: "sights" }]);

		expect(failures(expectNoGap, integration([]))).toEqual([]);
		expect(failures(expectNoGap, integration(gaps))).toHaveLength(1);
	});

	it("需求沒被涵蓋但統整員沒列缺漏時，引擎仍會退回適用的項目：gap 通過、noGap 不符", () => {
		const uncovered = integration([], ["kid-nap"]);
		const expectGap = integrate([
			{ kind: "gap", itemId: "sights", anyOf: ["rain-backup"] },
		]);
		const expectNoGap = integrate([{ kind: "noGap", itemId: "sights" }]);

		expect(failures(expectGap, uncovered)).toEqual([]);
		expect(failures(expectNoGap, uncovered)).toHaveLength(1);
		expect(
			failures(integrate([{ kind: "noGap", itemId: "transport" }]), uncovered),
		).toEqual([]);
	});

	it("格式不合格的統整結果不判定，回報原因", () => {
		expect(judgeRun(integrateCase, pack, { gaps: [] })).toMatchObject({
			status: "invalid-format",
		});
	});
});

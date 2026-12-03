import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type ContractKind,
	contractKinds,
	formatIssueList,
	validate,
} from "./index.js";

const fixturesRoot = join(import.meta.dirname, "../../fixtures/contracts");

interface InvalidFixture {
	reason: string;
	expectedIssuePath: string;
	document: unknown;
}

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(path, "utf8")) as T;
}

function fixtureFiles(kind: ContractKind, outcome: "valid" | "invalid") {
	const dir = join(fixturesRoot, kind, outcome);
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => ({ name, path: join(dir, name) }));
}

describe("行程資料完整範例（供網站與引擎測試共用）", () => {
	const result = validate(
		"itinerary",
		readJson(join(fixturesRoot, "itinerary/valid/tokyo-family.json")),
	);
	if (!result.ok) throw new Error("tokyo-family.json 應該通過驗證");
	const itinerary = result.value;
	const entries = itinerary.days.flatMap((day) => day.timeline);
	const provenances = [
		...itinerary.practicalInfo.map((info) => info.provenance),
		...itinerary.todos.map((todo) => todo.provenance),
		...entries.map((entry) => entry.provenance),
	];

	it("每日時間軸含交通、當地與本國幣別金額及匯率日期、雨天備案", () => {
		expect(entries.some((entry) => entry.getThere)).toBe(true);
		expect(entries.some((entry) => entry.rainPlan)).toBe(true);
		expect(entries.find((entry) => entry.cost)?.cost).toEqual({
			local: { amount: 4500, currency: "JPY" },
			home: { amount: 970, currency: "TWD" },
			rateDate: "2026-11-30",
		});
	});

	it("天氣涵蓋歷年氣候與每日預報兩種", () => {
		expect(itinerary.days.map((day) => day.weather?.kind)).toEqual([
			"climate",
			"forecast",
		]);
	});

	it("實用資訊含當地語言地址與緊急電話", () => {
		expect(itinerary.practicalInfo.map((info) => info.category)).toEqual([
			"lodging",
			"medical",
			"emergency",
		]);
		expect(itinerary.practicalInfo[0]?.place?.addressLocal).toBeDefined();
	});

	it("訂位憑證的 QR code 涵蓋代碼字串與圖片路徑兩種形式", () => {
		expect(itinerary.bookings.map((booking) => booking.qrCode)).toEqual([
			{ payload: "M1EXAMPLE/PASSENGER ABC123 TPENRT" },
			undefined,
			{ imagePath: "bookings/zoo-ticket.png" },
		]);
	});

	it("行前待辦含開賣時間與官方連結", () => {
		const ticketTodo = itinerary.todos.find((todo) => todo.salesOpenAt);
		expect(ticketTodo?.salesOpenAt).toBe("2027-02-28T10:00:00+09:00");
		expect(ticketTodo?.links).toHaveLength(1);
	});

	it("資訊狀態涵蓋已查證、推論、待確認三種", () => {
		expect(new Set(provenances.map((p) => p.status))).toEqual(
			new Set(["verified", "inferred", "unconfirmed"]),
		);
	});
});

describe.each(contractKinds)("%s 格式", (kind) => {
	it("至少各有一份通過與不通過的範例", () => {
		expect(fixtureFiles(kind, "valid").length).toBeGreaterThan(0);
		expect(fixtureFiles(kind, "invalid").length).toBeGreaterThan(0);
	});

	it.each(fixtureFiles(kind, "valid"))("通過：$name", ({ path }) => {
		const result = validate(kind, readJson(path));
		expect(result.ok ? [] : result.issues).toEqual([]);
	});

	it.each(fixtureFiles(kind, "invalid"))("不通過：$name", ({ path }) => {
		const fixture = readJson<InvalidFixture>(path);
		const result = validate(kind, fixture.document);
		expect(result.ok).toBe(false);
		// 要求「只有」預期的那個缺陷，避免範例因為別的錯誤而碰巧不通過
		expect(result.ok ? [] : result.issues.map((i) => i.path)).toEqual([
			fixture.expectedIssuePath,
		]);
	});
});

describe("formatIssueList", () => {
	it("每個問題一行，根層級的路徑寫成（根層級）", () => {
		expect(
			formatIssueList([
				{ path: "days.0.title", message: "必填" },
				{ path: "", message: "不是物件" },
			]),
		).toBe("- days.0.title：必填\n- （根層級）：不是物件");
	});
});

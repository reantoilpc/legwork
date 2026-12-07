import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validate } from "../contracts/index.js";
import type { Itinerary } from "../contracts/itinerary.js";
import { renderSite } from "./render.js";

const validDir = join(
	import.meta.dirname,
	"../../fixtures/contracts/itinerary/valid",
);

function loadItinerary(name: string): Itinerary {
	const result = validate(
		"itinerary",
		JSON.parse(readFileSync(join(validDir, name), "utf8")),
	);
	if (!result.ok) throw new Error(`${name} 應該通過驗證`);
	return result.value;
}

function indexHtml(itinerary: Itinerary): string {
	const page = renderSite(itinerary).find((p) => p.path === "index.html");
	if (!page) throw new Error("沒有產出 index.html");
	return page.html;
}

/** 不執行 JavaScript 時看得到的文字：去掉標籤並還原跳脫字元。 */
function visibleText(html: string): string {
	return (
		html
			// 整段 script 區塊（含內容，非貪婪）
			.replace(/<script[\s\S]*?<\/script>/g, "")
			// 任一 HTML 標籤
			.replace(/<[^>]+>/g, " ")
			// 還原 html.ts 跳脫的 5 個字元（&amp; 最後還原，避免二次還原）
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&amp;/g, "&")
			// 連續空白
			.replace(/\s+/g, " ")
	);
}

describe("行程網站首頁", () => {
	it("列出每一天與每個行程項目", () => {
		const text = visibleText(indexHtml(loadItinerary("tokyo-family.json")));

		expect(text).toContain("東京親子賞櫻");
		expect(text).toContain("2027-03-28");
		expect(text).toContain("抵達上野");
		expect(text).toContain("2027-03-29");
		for (const title of [
			"抵達成田機場",
			"飯店寄放行李、小孩午睡",
			"豬排飯晚餐",
			"上野動物園",
			"回飯店午睡",
		]) {
			expect(text).toContain(title);
		}
	});

	it("行程內容裡的 HTML 特殊字元原樣顯示，不會變成標籤", () => {
		const itinerary = loadItinerary("tokyo-family.json");
		itinerary.trip.title = '<script>alert("x")</script>';
		const firstEntry = itinerary.days[0]?.timeline[0];
		if (!firstEntry) throw new Error("範例缺少行程項目");
		firstEntry.title = "Tom & Jerry's <b>咖啡</b>";

		const html = indexHtml(itinerary);

		expect(html).not.toContain("<script");
		expect(html).not.toContain("<b>");
		const text = visibleText(html);
		expect(text).toContain('<script>alert("x")</script>');
		expect(text).toContain("Tom & Jerry's <b>咖啡</b>");
	});

	it("地點名稱以中文為主並列當地原名", () => {
		const itinerary = loadItinerary("tokyo-family.json");
		itinerary.trip.destination = {
			...itinerary.trip.destination,
			name: "東京都",
			nameLocal: "とうきょう",
		};

		const text = visibleText(indexHtml(itinerary));

		expect(text).toContain("地點：成田機場第 2 航廈（成田空港第2ターミナル）");
		expect(text).toContain("東京都（とうきょう）・2027-03-28");
	});

	it("當地原名與中文名稱相同時只顯示一次", () => {
		const text = visibleText(indexHtml(loadItinerary("tokyo-family.json")));

		expect(text).toContain("東京・2027-03-28");
		expect(text).not.toContain("東京（東京）");
	});

	it("跨午夜的項目標示結束時間在隔天", () => {
		const text = visibleText(indexHtml(loadItinerary("overnight-entry.json")));

		expect(text).toContain("23:30–隔天 05:10 夜間巴士往京都");
	});

	it("沒有安排的日子仍列出日期並說明沒有行程，極長的當地名稱完整保留", () => {
		const text = visibleText(
			indexHtml(loadItinerary("bangkok-edge-cases.json")),
		);

		expect(text).toContain("2027-07-02 這天沒有安排行程。");
		expect(text).toContain(
			"พระบรมมหาราชวังและวัดพระศรีรัตนศาสดารามซึ่งเป็นสถานที่ศักดิ์สิทธิ์ที่สุดแห่งหนึ่งของประเทศไทย",
		);
	});

	it.each([
		"tokyo-family.json",
		"bangkok-edge-cases.json",
		"overnight-entry.json",
		"with-assumptions.json",
	])("%s 的頁面不含任何 JavaScript", (name) => {
		for (const page of renderSite(loadItinerary(name))) {
			// script 標籤、行內事件屬性（on…=）或 javascript: 網址
			expect(page.html).not.toMatch(/<script|\son[a-z]+=|javascript:/i);
		}
	});
});

describe("行程網站首頁的預算摘要", () => {
	it("有預算摘要時顯示估計花費區間與含哪些類別", () => {
		const text = visibleText(
			indexHtml(loadItinerary("with-budget-summary.json")),
		);

		expect(text).toContain(
			"估計花費 26000～34600 TWD（約 120000～160000 JPY，匯率 2026-11-30，含門票、交通、餐費）",
		);
		expect(text).not.toContain("超支理由");
	});

	it("下限與上限的匯率日期不同時，兩個日期都標出來", () => {
		const itinerary = loadItinerary("with-budget-summary.json");
		const { budgetSummary } = itinerary;
		if (!budgetSummary) throw new Error("fixture 要有預算摘要");
		const text = visibleText(
			indexHtml({
				...itinerary,
				budgetSummary: {
					...budgetSummary,
					high: { ...budgetSummary.high, rateDate: "2026-12-04" },
				},
			}),
		);

		expect(text).toContain(
			"估計花費 26000～34600 TWD（約 120000～160000 JPY，下限匯率 2026-11-30、上限匯率 2026-12-04，含門票、交通、餐費）",
		);
	});

	it("有超支理由時一併顯示", () => {
		const text = visibleText(
			indexHtml(loadItinerary("budget-overrun-with-reason.json")),
		);

		expect(text).toContain(
			"超支理由：上限超出預算 8,000 TWD，因為住宿旺季漲價",
		);
	});

	it("舊行程沒有預算摘要時不顯示、也不出錯", () => {
		const text = visibleText(indexHtml(loadItinerary("tokyo-family.json")));

		expect(text).not.toContain("估計花費");
	});
});

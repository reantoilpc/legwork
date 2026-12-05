import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validate } from "../contracts/index.js";

// 引擎 skill 讀這份檔案原樣當作 Workflow 的 args.pack，格式錯了要到實跑才會發現
const packFile = join(
	import.meta.dirname,
	"../../.claude/skills/legwork/packs/travel.json",
);

describe("引擎 skill 內附的旅行最小套件", () => {
	const result = validate("pack", JSON.parse(readFileSync(packFile, "utf8")));

	function find(id: string) {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const found = result.value.items.find((item) => item.id === id);
		if (!found) throw new Error(`套件應該有 ${id} 研究項目`);
		return found;
	}

	it("符合套件契約", () => {
		expect(result.ok ? [] : result.issues).toEqual([]);
	});

	it("有「景點與時段」與「交通」兩個研究項目，交通依賴景點", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		expect(result.value.items.map((item) => item.id)).toEqual([
			"sights",
			"transport",
		]);
		expect(find("transport").dependsOn).toEqual(["sights"]);
		expect(find("sights").dependsOn).toBeUndefined();
	});

	it("景點的研究要點不再負責住宿過去的交通，由交通項目負責", () => {
		expect(find("sights").researchBrief).not.toContain(
			"從住宿過去的交通與時間",
		);
		expect(find("transport").researchBrief).toContain("住宿與每個排定景點之間");
	});

	it("交通的研究要點涵蓋路線時間、無階梯動線、計程車備案、票券與往返機場", () => {
		const brief = find("transport").researchBrief;
		for (const keyword of [
			"轉乘與步行",
			"無階梯動線與電梯",
			"車程與車資",
			"交通票券",
			"往返機場",
		]) {
			expect(brief).toContain(keyword);
		}
	});

	it("無階梯動線與計程車退路只在需求有提到時才查，不是每趟旅行的必要條件", () => {
		const { researchBrief, rubric } = find("transport");
		expect(researchBrief).toContain("需求有提到");
		expect(researchBrief).toContain("需求寫了查不到時的退路");
		expect(rubric).toContain("需求有提到");
		expect(rubric).not.toContain("推嬰兒車的路線要有");
	});

	it("交通的審核標準要求路線時間有來源、不得低估、要有休息時間、考慮小孩作息與旺季，金額附幣別", () => {
		const rubric = find("transport").rubric;
		for (const keyword of [
			"所需時間沒有來源",
			"寫出試過的來源",
			"移動時間低估到趕不上下一個安排",
			"沒有留下休息時間",
			"小孩午睡時段",
			"旺季",
			"金額要附幣別",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("交通的審核只擋會讓行程走不通的問題，細節寫進建議，避免每輪挑出新細節而卡住（#19 沙箱實跑）", () => {
		const rubric = find("transport").rubric;
		for (const keyword of [
			"只有會讓行程走不通的問題才不通過",
			"主要路線（雨天備案以外）的所需時間沒有來源",
			"雨天備案的路線只要交通方式與概略時間合理，可以用距離和平均車速估算並註明是估算",
			"寫進建議，不退回",
		]) {
			expect(rubric).toContain(keyword);
		}
		expect(rubric).toContain(
			"沒有含轉乘等車、步行與帶小孩的速度，旅行碰上旺季時沒有加上旺季緩衝",
		);
		expect(rubric).toContain(
			"(1) 漏掉住宿與排定景點之間、景點之間或往返機場的路線",
		);
		expect(rubric).toContain("(6) 雨天備案的時段對不上它要取代的安排");
		expect(rubric).toContain("最常見的 2～3 種");
		expect(rubric).toContain("但符合 (1)～(6) 的仍不通過");
		// 估算只限雨天備案：整份標準只能出現這一次，不能放寬到主要路線
		expect(rubric.split("距離和平均車速估算")).toHaveLength(2);
		expect(rubric).not.toContain("漏掉任何一段都不通過");
		expect(rubric).not.toContain("估得比來源短就不通過");
	});

	it("交通的研究範圍：雨天備案只寫概略交通，票券只比較最常見的幾種", () => {
		const brief = find("transport").researchBrief;
		expect(brief).toContain("雨天備案的路線只要寫交通方式和概略時間");
		expect(brief).toContain("照它要取代的時段算");
		expect(brief).toContain("最常見的 2～3 種票券");
	});

	it("景點的審核標準包含休息時間、小孩午睡與旺季人潮", () => {
		const rubric = find("sights").rubric;
		for (const keyword of ["午睡時段", "休息時間", "旺季"]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("審核標準、研究要點與統整標準都寫明雨天備案是當天景點以外另排的室內地點，室內景點本身不算", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const sights = result.value.items.find((item) => item.id === "sights");
		if (!sights) throw new Error("套件應該有 sights 研究項目");
		const texts = [
			sights.rubric,
			sights.researchBrief,
			result.value.integratorRubric,
		];
		for (const text of texts) {
			expect(text).toContain("當天景點以外另排的室內地點");
			expect(text).toContain("室內景點本身不算備案");
		}
	});
});

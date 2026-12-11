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

	it("有景點、交通、餐廳、購物、實用資訊、票券預購、天氣七個研究項目，購物依賴景點與餐廳、實用資訊依賴景點、票券預購依賴景點與交通、天氣不依賴", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		expect(result.value.items.map((item) => item.id)).toEqual([
			"sights",
			"transport",
			"restaurants",
			"shopping",
			"practical",
			"tickets",
			"weather",
		]);
		expect(find("tickets").title).toBe("票券預購");
		expect(find("tickets").dependsOn).toEqual(["sights", "transport"]);
		expect(find("shopping").dependsOn).toEqual(["sights", "restaurants"]);
		expect(find("practical").dependsOn).toEqual(["sights"]);
		expect(find("weather").dependsOn).toBeUndefined();
		expect(find("transport").dependsOn).toEqual(["sights"]);
		expect(find("restaurants").dependsOn).toEqual(["sights"]);
		expect(find("restaurants").title).toBe("餐廳");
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

	it("景點的排程要留午餐與晚餐時間，晚餐要能在回住宿時限前吃完（sandbox16 主題店排到 18:15、晚餐只剩約 30 分鐘而停下）", () => {
		const { researchBrief, rubric } = find("sights");
		expect(researchBrief).toContain(
			"用餐時間（午餐、晚餐各約 1 小時，含往返附近餐廳的移動",
		);
		expect(researchBrief).toContain("下午最後一個景點離住宿遠時要提早結束");
		expect(researchBrief).toContain("可以用距離和平均速度估算並註明是估算");
		expect(researchBrief).toContain("需求沒寫航班時間就兩餐都留");
		expect(rubric).toContain(
			"每天要留午餐與晚餐各約 1 小時（含往返附近餐廳的移動），吃完晚餐要能在回住宿的時限前回到住宿，這些移動時間用距離估算並註明即可，不要求另查來源",
		);
		expect(rubric).toContain(
			"抵達日與離開日依需求寫的航班時間在機上或移動中的那一餐不用留（需求沒寫航班時間就兩餐都留）",
		);
		expect(rubric).toContain(
			"需求寫明住宿已含的那一餐不用留往返餐廳的時間，但要在住宿的用餐時間前回到住宿",
		);
		expect(rubric).toContain("依航班時間在機上或移動中的那一餐除外");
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

	it("景點、餐廳、購物、實用資訊的研究要點與審核標準共用同一組仍在營業的定義與標籤（sandbox18、#97、#100）", () => {
		const stillOpenProof =
			"官方網站，或官方社群 6 個月內（從讀取日期往回算）有日期的貼文，或官方售票或訂位頁，只靠沒有閉館或閉店公告不算";
		const closureSigns =
			"寫明已歇業、閉館或閉店（不再營業，不是休館日、公休日或每天的閉館、打烊時間）、停業，或長期休館或休業且沒寫明行程日期前重新開放，或官網網域已轉到無關網站";
		const closureRebuttal =
			"6 個月內（從讀取日期往回算）、日期不早於歇業跡象的官方公告或貼文，證明仍在營業或寫明行程日期前重新開放（歇業跡象沒有日期就只看 6 個月內），或可預訂行程日期的官方售票或訂位頁";
		for (const id of ["sights", "restaurants", "shopping", "practical"]) {
			const { researchBrief, rubric } = find(id);
			for (const text of [researchBrief, rubric]) {
				expect(text).toContain(stillOpenProof);
				expect(text).toContain(closureSigns);
				expect(text).toContain(closureRebuttal);
				expect(text).toContain("仍在營業未確認");
			}
			expect(researchBrief).toContain(
				"查證時讀到的來源（不論是否引用）有歇業跡象時要在說明寫明",
			);
			expect(rubric).toContain(
				"沒有仍在營業的佐證、又沒有標「仍在營業未確認」",
			);
			expect(rubric).toContain("有歇業跡象、卻沒有能推翻它的佐證");
		}
	});

	it("歇業跡象又推翻不了時的處理：景點、餐廳、實用資訊改找其他地點，購物不換店也不排進時間軸或有空再去並寫明依據（#100）", () => {
		for (const id of ["sights", "restaurants", "practical"]) {
			expect(find(id).researchBrief).toContain(
				"沒有能推翻它的佐證就不要排，改找其他",
			);
		}
		const shopping = find("shopping");
		expect(shopping.researchBrief).toContain("清單是擁有者給的，不自行換店");
		expect(shopping.researchBrief).toContain(
			"不排進時間軸，也不列為有空再去，報告寫明歇業依據",
		);
		expect(shopping.rubric).toContain("還是排進時間軸或列為有空再去");
		expect(find("practical").researchBrief).toContain("只限兒科診所與夜間急診");
		expect(find("practical").researchBrief).toContain(
			"代表處與當地緊急電話不適用",
		);
	});

	it("統整標準：四個項目標未確認的都寫進 note 並標 provenance unconfirmed，其他項目的研究結果有歇業跡象而該項目推翻不了就退回，購物清單的歇業店寫進 todos（sandbox18、#97、#100）", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const rubric = result.value.integratorRubric;
		for (const keyword of [
			"景點、餐廳、購物與實用資訊（兒科診所與夜間急診）標「仍在營業未確認」的",
			"寫在該筆的 note（雨天備案寫在 rainPlan 的 detail）",
			"provenance status 也標 unconfirmed",
			"其他項目的研究結果指出某個項目排定的地點",
			"照該項目審核標準的定義",
			"跨項目衝突",
			"退回排定該地點的項目",
			"problem 寫明其他項目查到的歇業依據",
			"該項目有能推翻的佐證就不退回",
			"並列兩邊的依據",
			"購物清單上的店有歇業跡象",
			"加進 todos",
			"請擁有者出發前確認或從清單拿掉",
			"列為有空再去的店沒有自己的條目，仍在營業未確認只寫在附帶說明它的那筆 note 的文字裡，不改那筆的 provenance status",
		]) {
			expect(rubric).toContain(keyword);
		}
		expect(rubric).not.toContain("景點項目排定的景點或雨天備案有歇業跡象");
	});

	it("餐廳的研究範圍：每天只選一家午餐與一家晚餐，在當天景點或住宿附近，不查早餐點心與備用餐廳，機上或住宿已含的餐不用查", () => {
		const brief = find("restaurants").researchBrief;
		for (const keyword of [
			"每天一家午餐與一家晚餐",
			"當天排定景點或住宿附近",
			"不查早餐、點心與備用餐廳",
			"在機上或移動中的那一餐",
			"住宿已含的那一餐不用查，報告要列出不用查的餐與原因",
			"推定午餐與晚餐的用餐時段",
			"需求沒寫航班時間就兩餐都查",
			"用餐時段要避開小孩午睡，吃完要接得上下一個安排",
			"從前一個安排過去的交通方式與概略時間",
		]) {
			expect(brief).toContain(keyword);
		}
	});

	it("餐廳的研究員政策：日本以 Tabelog 為主但只讀英文版個別店家頁、不批量、不保存、不逐字複製，讀不到就停止並改用替代來源（3b 實測）", () => {
		const brief = find("restaurants").researchBrief;
		for (const keyword of [
			"目的地在日本時以 Tabelog 為主",
			"tabelog.com/en/",
			"已入圍店家的個別店家頁，不讀日文版",
			"不爬搜尋列表、不翻頁、不批量抓取、不保存整頁內容",
			"不逐字複製評論",
			"讀取日期",
			"403 或驗證頁就停止，不重試、不換方式繞過",
			"Tabelog 無法讀取",
			"已讀取就列為來源之一",
			"Retty",
			"Hot Pepper Gourmet",
			"官方網站與官方社群",
			"旅遊部落格",
			"目的地不在日本時，寫出採用的當地主流平台與每家在該平台的讀取狀態",
			"Google Maps 與一休不是必備來源；只有這兩個平台才有的資訊，標明需人工確認",
		]) {
			expect(brief).toContain(keyword);
		}
	});

	it("餐廳的研究要點涵蓋獨立來源、刷評價檢查結果、來源矛盾、營業時間、家庭條件", () => {
		const brief = find("restaurants").researchBrief;
		for (const keyword of [
			"每個來源都要附網址與讀取日期",
			"同一經營者的來源（例如官方網站與官方社群）或轉述同一來源的內容只算 1 個，沒有網址的記憶或推測不算來源",
			"每家都要寫出刷評價檢查結果（有疑慮或未見跡象，並寫出依據）",
			"短期集中的五星評價",
			"空泛的模板評論",
			"送禮換評價",
			"來源之間的矛盾照實並列",
			"有來源的營業時間，查不到營業時間就換一家",
			"評分與評論數找不到寫「未取得」",
			"可否帶小孩、兒童椅、是否要預約、排隊時間、公休日",
			"Tabelog 的親子說明只算其中一個來源",
			"需求有提到推嬰兒車或行動不便時，家庭條件加上嬰兒車能否推進店內",
			"需求沒提到就不查",
			"不違反需求的替代做法（例如出發前致電確認，或改選同區確認可推入的店）",
			"未取得",
			"「未列」並建議出發前致電或查官方頁",
			"不推估",
			"每家列出每人價格帶並附幣別",
		]) {
			expect(brief).toContain(keyword);
		}
	});

	it("餐廳的審核只擋會讓行程走不通或資訊不可信的問題，細節寫進建議（#19 的教訓）", () => {
		const rubric = find("restaurants").rubric;
		for (const keyword of [
			"只有會讓行程走不通或資訊不可信的問題才不通過",
			"(1) 某一天缺午餐或晚餐的餐廳（抵達日與離開日依需求寫的航班時間在機上或移動中的那一餐、需求寫明住宿已含的那一餐不算缺）",
			"(2) 任一家餐廳附網址與讀取日期且彼此獨立的來源少於 2 個，同一經營者或轉述同一來源的只算 1 個",
			"(3) 沒有明列每家在當地主流平台的讀取狀態（日本是 Tabelog，已讀取或無法讀取），或已讀取卻沒有列為來源",
			"主流平台無法讀取時，其他來源達 2 個即可",
			"(4) 營業時間沒有來源，或排定那天公休、營業時間對不上報告寫的用餐時段",
			"(5) 沒寫從前一個安排過去的交通方式與概略時間，或這段時間讓用餐或下一個安排趕不上",
			"(6) 排定的餐廳沒有仍在營業的佐證、又沒有標「仍在營業未確認」",
			"(7) 排定的餐廳有歇業跡象、卻沒有能推翻它的佐證",
			"(8) 家庭條件（可否帶小孩、兒童椅、預約、排隊時間、公休日；需求有提到推嬰兒車或行動不便時加上嬰兒車能否推進店內，查不到要寫不違反需求的替代做法）",
			"(9) 某家沒有寫出刷評價檢查結果，或報告裡引用的內容彼此矛盾卻只寫了其中一邊",
			"(10) 逐字複製評論，或引用 Tabelog 日文版網址（不是 tabelog.com/en/）",
			"(11) 評分或評論數沒有任何來源，卻寫了推估的數字而不是「未取得」",
			"寫進建議，不退回，但符合 (1)～(11) 的仍不通過",
			"審核員自己另外看到的刷評價疑慮或另外找到的來源矛盾",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("餐廳的審核以研究員記錄的讀取結果為準，審核員自己讀不到不退回（Tabelog 會依環境擋 403，見 3b 實測）", () => {
		expect(find("restaurants").rubric).toContain(
			"以研究員記錄的讀取結果為準，審核員自己讀不到某個網址不據此退回",
		);
	});

	it("統整的標準：午餐晚餐採用餐廳項目的結果並帶上刷評價疑慮的標示，早餐與點心不查、不當成缺口（sandbox15 統整員把沒查餐廳列為缺口而停下）", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const rubric = result.value.integratorRubric;
		expect(rubric).toContain(
			"午餐與晚餐採用餐廳項目的結果，刷評價有疑慮的店，要在該餐的說明寫明；早餐、點心與餐廳項目列為不用查的那一餐都不查，不要當成缺口，這些餐費可以概估並註明是估算",
		);
	});

	it("問卷新增購物清單與旅遊保險理賠電話，兩題都是選填", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const questions = new Map(
			result.value.intakeQuestions.map((q) => [q.id, q.text]),
		);
		expect(questions.get("shopping-list")).toContain("購物清單");
		expect(questions.get("shopping-list")).toContain("沒有就不查");
		expect(questions.get("insurance-phone")).toContain("旅遊保險");
		expect(questions.get("insurance-phone")).toContain("沒有可以略過");
	});

	it("購物：沒有購物清單就不查並寫明，清單裡排不進行程的店列為有空再去且不動景點時段，不壓縮午睡、用餐與回住宿", () => {
		const { researchBrief, rubric } = find("shopping");
		for (const keyword of [
			"需求沒有購物清單，不查",
			"有空再去",
			"附近的已排定景點或區域",
			"概略所需時間",
			"因歇業跡象不排的店不適用這一句",
			"不更動景點的時段",
			"午睡、用餐與回住宿",
			"kind 為 shopping",
			"沒有來源營業時間的店只能列為「有空再去」，不排進時間軸，並建議出發前確認",
			"需求有提到推嬰兒車或行動不便時，加上嬰兒車能否推進店內與無階梯動線，查不到寫「未取得」並寫出不違反需求的替代做法，需求沒提到就不查",
		]) {
			expect(researchBrief).toContain(keyword);
		}
		for (const keyword of [
			"只有會讓行程走不通或資訊不可信的問題才不通過",
			"需求沒有購物清單而寫「需求沒有購物清單，不查」不算缺漏",
			"以下寫進建議，不退回，但符合 (1)～(7) 的仍不通過",
			"(1) 排進時間軸的店沒有營業時間來源",
			"有空再去的店查不到營業時間寫「未取得」可以接受",
			"(5) 需求有提到推嬰兒車或行動不便時，店家沒有寫嬰兒車能否推進店內與無階梯動線",
			"以研究員記錄的讀取結果為準，審核員自己讀不到某個網址不據此退回",
			"(2) 更動了景點的時段",
			"(3) 購物壓縮到午睡、用餐或回住宿的時限",
			"(4) 排不進行程的店沒有寫附近的已排定景點或區域與概略所需時間（因歇業跡象不排的店不適用）",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("實用資訊：醫療只限住宿附近一家兒科與一家夜間急診，地址未知不編造，擁有者提供的資訊用需求編號當來源，每項附來源", () => {
		const { researchBrief, rubric } = find("practical");
		for (const keyword of [
			"住宿與每個排定景點的當地語言地址",
			"住宿附近的 1 家兒科診所與 1 家夜間急診",
			"營業時間、電話、當地語言地址",
			"本國駐當地的代表處",
			"依需求判斷本國，不要寫死",
			"當地緊急電話",
			"待擁有者提供",
			"不編造地址",
			"category 為 insurance",
			"來源填 { requirementId: 需求編號 }",
			"不需要網址，可以標 verified",
			"查不到寫「未取得」並寫出試過的來源",
			"每一項都附來源",
		]) {
			expect(researchBrief).toContain(keyword);
		}
		for (const keyword of [
			"只有會讓行程走不通或資訊不可信的問題才不通過",
			"(1) 任何一項沒有來源（擁有者在需求提供的資訊以需求編號當來源即可，不需要網址；",
			"以研究員記錄的讀取結果為準，審核員自己讀不到某個網址不據此退回）",
			"查不到的當地地址寫「未取得」並寫出試過的來源",
			"(2) 編造住宿的確切地址",
			"(3) 缺住宿附近的兒科或夜間急診",
			"(4) 缺代表處或當地緊急電話",
			"(5) 缺住宿或任一排定景點的當地語言地址",
			"(6) 擁有者在需求提供的資訊沒有放進來，或來源沒有填需求編號",
			"以下寫進建議，不退回，但符合 (1)～(8) 的仍不通過",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("票券預購：只列非預購不可的票，交通票券只查交通已決定買的，寫明開賣時間、官方購票連結與實名要準備什麼，不收集個資、不做任何訂購動作（#20）", () => {
		const { researchBrief, rubric } = find("tickets");
		for (const keyword of [
			"必須預約、要指定日期或時段、常賣完",
			"現場買得到的不列",
			"交通項目已決定要買的票券",
			"已排定景點的票",
			"開賣時間",
			"官方購票連結",
			"官方網站指定或連結的售票管道",
			"不是代售或轉售網站",
			"需要指定席或座位預約、常賣完的車票（例如新幹線指定席）",
			"官方未說明",
			"是否實名",
			"要準備哪些資料",
			"不收集、不保存任何實際的個人資料",
			"不登入、不加入購物車、不送出表單、不付款",
			"查不到開賣時間時標為推論並寫出推論依據",
			"不需要預購任何票券時，報告寫明「沒有需要預購的票券」，這不是缺口",
		]) {
			expect(researchBrief).toContain(keyword);
		}
		for (const keyword of [
			"只有會讓行程走不通或資訊不可信的問題才不通過：(1)",
			"以下寫進建議，不退回，但符合 (1)～(4) 的仍不通過：列了現場買得到的票或交通項目沒有決定要買的交通票券",
			"官方網站指定或連結的售票管道",
			"官方未說明",
			"(4) 研究結果有登入、加入購物車、送出表單或付款等訂購動作",
			"以研究員記錄的讀取結果為準，審核員自己讀不到某個網址不據此退回",
			"沒有需要預購的票券而寫明「沒有需要預購的票券」不算缺漏",
			"實名",
		]) {
			expect(rubric).toContain(keyword);
		}
		expect(rubric).not.toContain("請研究員拿掉");
	});

	it("統整的標準：每個預購票券寫進 todos，填 salesOpenAt、官方連結與 detail 的實名資訊，開賣時間是推論時 provenance 與說明要反映，沒有預購票券不是缺口（#20）", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const rubric = result.value.integratorRubric;
		for (const keyword of [
			"票券預購項目的每一個票券各寫成 todos 的一筆",
			"salesOpenAt 填開賣時間",
			"links 放官方購票連結",
			"detail 寫實名與要準備的資料",
			"開賣時間是推論時 provenance status 標 unconfirmed",
			"沒有需要預購的票券不是缺口",
			"知道時刻就用帶時差的格式，例如 2027-01-10T10:00:00+09:00，不要寫 Asia/Tokyo 這類時區名稱",
			"研究顯示現場買得到的票，以及交通項目沒有決定要買的交通票券，不寫進 todos",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("天氣：查該期間的歷年氣候與穿著建議，附氣象來源，不查每日預報", () => {
		const { researchBrief, rubric } = find("weather");
		for (const keyword of [
			"平均最高溫與最低溫",
			"降雨量或雨天數",
			"穿著建議",
			"每日預報不在這個項目",
		]) {
			expect(researchBrief).toContain(keyword);
		}
		for (const keyword of [
			"只有會讓行程走不通或資訊不可信的問題才不通過：(1)",
			"網址與讀取日期",
			"以下寫進建議，不退回，但符合 (1)～(3) 的仍不通過",
			"以研究員記錄的讀取結果為準，審核員自己讀不到某個網址不據此退回",
		]) {
			expect(rubric).toContain(keyword);
		}
	});

	it("統整的標準：購物選項、實用資訊、每日氣候天氣各採對應項目的結果，查不到或不查的不當成缺口", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		const rubric = result.value.integratorRubric;
		for (const keyword of [
			"購物地點的移動時間採用購物項目的估算",
			"購物項目只有排得進既有空檔的店才放進時間軸（kind 為 shopping）",
			"practicalInfo 採用實用資訊項目的結果",
			"擁有者提供的資訊來源填 requirementId",
			"每天的 weather 採用天氣項目的結果，kind 為 climate",
			"有空再去的選項寫進附近景點的 note，只有區域而沒有附近的已排定景點時，寫進當天時間軸中離該區域最近（地理位置）的那一筆的 note",
			"購物清單的每一項都已排進時間軸、列為有空再去（寫明附近景點或區域與所需時間），或因歇業跡象加進 todos 就算涵蓋，不是缺口",
			"購物地點的無階梯動線或路線問題退回購物項目，不退回交通項目（交通只研究景點的路線）",
			"列為不查的項目不要當成缺口",
		]) {
			expect(rubric).toContain(keyword);
		}
	});
});

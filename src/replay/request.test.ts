import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import { roles } from "../engine/roles.js";
import { replayRequest } from "./request.js";
import { integrateCase, pack, research, reviewCase } from "./testing.js";

describe("重建送給 agent 的提示詞與選項", () => {
	it("審核案例用目前套件的審核標準，帶審核員的角色與 verdict schema", () => {
		const { prompt, options } = replayRequest(reviewCase, pack);

		expect(prompt).toContain("RUBRIC-SIGHTS");
		expect(prompt).toContain(JSON.stringify(research));
		expect(options).toMatchObject({
			...roles.review,
			schema: toWorkflowSchema("verdict"),
		});
	});

	it("審核案例只列適用於該項目的需求，依賴項目的研究結果放進提示詞", () => {
		const { prompt } = replayRequest(
			{
				...reviewCase,
				itemId: "transport",
				dependencies: { sights: { ...research, summary: "景點研究 DEP" } },
			},
			pack,
		);

		expect(prompt).toContain("[kid-nap]");
		expect(prompt).not.toContain("[rain-backup]");
		expect(prompt).toContain("景點研究 DEP");
		expect(prompt).toContain("RUBRIC-TRANSPORT");
	});

	it("審核案例是第一輪審核：沒有重查原因，也不是重審", () => {
		const { prompt } = replayRequest(reviewCase, pack);

		expect(prompt).not.toContain("這次重查的原因");
		expect(prompt).not.toContain("這是重審");
	});

	it("統整案例用目前套件的統整標準，帶統整員的角色與 integration schema，沒有上次未解決的問題", () => {
		const { prompt, options } = replayRequest(integrateCase, pack);

		expect(prompt).toContain("RUBRIC-INTEGRATOR");
		expect(prompt).toContain("現在時間：2027-03-20T09:00:00+08:00");
		expect(prompt).not.toContain("上次統整未解決的問題");
		expect(options).toMatchObject({
			...roles.integrate,
			schema: toWorkflowSchema("integration"),
		});
	});
});

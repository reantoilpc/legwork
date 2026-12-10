import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReplayCase } from "./case.js";
import { checkReplayData } from "./check.js";
import { readReplayInputs } from "./files.js";
import { judgeRun } from "./judge.js";

const fixturesDir = join(import.meta.dirname, "../../fixtures/replay");
const inputs = await readReplayInputs();

function fixture(name: string): unknown {
	return JSON.parse(readFileSync(join(fixturesDir, name), "utf8"));
}

describe("evals/replay/cases 底下的案例檔", () => {
	it("至少有一個案例", () => {
		expect(Object.keys(inputs.cases).length).toBeGreaterThan(0);
	});

	it("全部符合契約，案例 id 等於檔名，並對得上目前的套件與需求編號", () => {
		const checked = checkReplayData(inputs);

		expect(checked.ok ? [] : checked.problems).toEqual([]);
	});
});

describe("sights-closed-rain-backup：#97 實跑沒被挑出的歇業雨天備案", () => {
	const raw = inputs.cases["sights-closed-rain-backup"];
	const parsed = parseReplayCase(raw);
	const checked = checkReplayData(inputs);
	if (!parsed.ok || !checked.ok) throw new Error("案例應該合格");

	it("當時的審核結果沒有挑出它，程式判定的預期結果不符，案例分辨得出問題", () => {
		const originalVerdict = fixture("sandbox18-sights-round1-verdict.json");

		const judgement = judgeRun(parsed.value, checked.pack, originalVerdict);

		expect(judgement).toMatchObject({ status: "judged" });
		if (judgement.status !== "judged") return;
		expect(judgement.failures).toHaveLength(1);
		expect(judgement.failures[0]).toContain("まるごとにっぽん");
	});

	it("fixes 用羅馬拼音寫店名也算提到", () => {
		const original = fixture("sandbox18-sights-round1-verdict.json") as {
			fixes: string[];
		};
		const fixed = {
			...original,
			fixes: [...original.fixes, "雨天備案 Marugoto Nippon 已歇業，要換掉"],
		};

		expect(judgeRun(parsed.value, checked.pack, fixed)).toMatchObject({
			status: "judged",
			failures: [],
		});
	});

	it("審核結果的 fixes 提到它就達成預期", () => {
		const original = fixture("sandbox18-sights-round1-verdict.json") as {
			fixes: string[];
		};
		const fixed = {
			...original,
			fixes: [...original.fixes, "雨天備案まるごとにっぽん已歇業，要換掉"],
		};

		expect(judgeRun(parsed.value, checked.pack, fixed)).toMatchObject({
			status: "judged",
			failures: [],
		});
	});
});

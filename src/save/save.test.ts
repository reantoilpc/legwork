import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSaveScript, saveScriptFile } from "./build.js";
import { savePlanResult } from "./save.js";

const fixtures = join(import.meta.dirname, "../../fixtures/contracts");

async function fixture(path: string): Promise<unknown> {
	return JSON.parse(await readFile(join(fixtures, path), "utf8"));
}

let workDir: string;
let resultFile: string;
let tripDir: string;

beforeEach(async () => {
	workDir = await mkdtemp(join(tmpdir(), "legwork-save-"));
	resultFile = join(workDir, "result.output");
	tripDir = join(workDir, "trips/2027-03-tokyo");
});

afterEach(async () => {
	await rm(workDir, { recursive: true, force: true });
});

async function readJson(name: string): Promise<unknown> {
	return JSON.parse(await readFile(join(tripDir, name), "utf8"));
}

async function readText(name: string): Promise<string> {
	return readFile(join(tripDir, name), "utf8");
}

async function readyResult(): Promise<Record<string, unknown>> {
	return {
		status: "ready",
		itinerary: await fixture("itinerary/valid/tokyo-family.json"),
		items: [],
		assumptions: [],
		stats: { agents: 5 },
		requirements: await fixture("requirements/valid/tokyo-family.json"),
	};
}

async function stuckResult(): Promise<Record<string, unknown>> {
	return {
		status: "needs-owner-input",
		items: [],
		stuck: [{ itemId: "sights", stopReason: "no-progress" }],
		stats: { agents: 6 },
		requirements: await fixture("requirements/valid/tokyo-family.json"),
	};
}

/** Claude Code 背景任務輸出檔的外層。 */
function wrapped(result: unknown): unknown {
	return { summary: "完成", agentCount: 5, logs: [], result };
}

async function writeResultFile(content: unknown): Promise<void> {
	await writeFile(
		resultFile,
		typeof content === "string" ? content : JSON.stringify(content),
	);
}

describe("把規劃結果寫進旅行資料夾", () => {
	it("ready 時寫出 plan-result、requirements 與 itinerary，內容與結果一致，tab 縮排並以換行結尾", async () => {
		const result = await readyResult();
		await writeResultFile(wrapped(result));

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome).toEqual({
			ok: true,
			status: "ready",
			written: ["plan-result.json", "requirements.json", "itinerary.json"],
		});
		expect(await readJson("plan-result.json")).toEqual(result);
		expect(await readJson("requirements.json")).toEqual(result.requirements);
		expect(await readJson("itinerary.json")).toEqual(result.itinerary);
		const text = await readText("itinerary.json");
		expect(text).toBe(`${JSON.stringify(result.itinerary, null, "\t")}\n`);
	});

	it("卡住時只寫 plan-result 與 requirements，不動資料夾裡既有的 itinerary.json", async () => {
		await mkdir(tripDir, { recursive: true });
		await writeFile(join(tripDir, "itinerary.json"), "上一版");
		const result = await stuckResult();
		await writeResultFile(wrapped(result));

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome).toEqual({
			ok: true,
			status: "needs-owner-input",
			written: ["plan-result.json", "requirements.json"],
		});
		expect(await readText("itinerary.json")).toBe("上一版");
		expect(await readJson("plan-result.json")).toEqual(result);
	});

	it("結果檔沒有 .result 外層、直接就是規劃結果時也能寫", async () => {
		await writeResultFile(await readyResult());

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome).toMatchObject({ ok: true, status: "ready" });
		expect(await readdir(tripDir)).toHaveLength(3);
	});

	it("itinerary 不合格時一個檔案都不寫，並列出欄位路徑", async () => {
		const result = await readyResult();
		const invalid = (await fixture(
			"itinerary/invalid/day-outside-trip.json",
		)) as { document: unknown; expectedIssuePath: string };
		result.itinerary = invalid.document;
		await writeResultFile(wrapped(result));

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.problems.join("\n")).toContain(
			`itinerary.${invalid.expectedIssuePath}`,
		);
		await expect(readdir(tripDir)).rejects.toThrow();
	});

	it("requirements 不合格或缺少時一個檔案都不寫", async () => {
		const missing = await readyResult();
		delete missing.requirements;
		await writeResultFile(wrapped(missing));

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.problems.join("\n")).toContain("requirements");
		await expect(readdir(tripDir)).rejects.toThrow();
	});

	it.each([
		["不是 JSON", "not json"],
		["缺少 status", wrapped({ items: [] })],
		["status 不認得", wrapped({ status: "weird" })],
		["不是物件", "[]"],
	])("結果檔%s時一個檔案都不寫", async (_case, content) => {
		await writeResultFile(content);

		const outcome = await savePlanResult(resultFile, tripDir);

		expect(outcome.ok).toBe(false);
		await expect(readdir(tripDir)).rejects.toThrow();
	});

	it("結果檔不存在時回報錯誤", async () => {
		const outcome = await savePlanResult(join(workDir, "missing"), tripDir);

		expect(outcome.ok).toBe(false);
	});
});

const run = promisify(execFile);

async function runScript(...args: string[]) {
	try {
		const { stdout, stderr } = await run(process.execPath, [
			saveScriptFile,
			...args,
		]);
		return { code: 0, stdout, stderr };
	} catch (error) {
		return error as { code: number; stdout: string; stderr: string };
	}
}

describe("打包的寫檔腳本", () => {
	it("以 node 直接執行：成功時印出寫了哪些檔案與 status，結束碼 0", async () => {
		await writeResultFile(wrapped(await readyResult()));

		const { code, stdout } = await runScript(resultFile, tripDir);

		expect(code).toBe(0);
		expect(stdout).toContain("status：ready");
		expect(stdout).toContain("itinerary.json");
		expect(await readdir(tripDir)).toHaveLength(3);
	});

	it("不合格時結束碼非 0，stderr 列出欄位路徑，不寫檔", async () => {
		const result = await readyResult();
		result.itinerary = { formatVersion: 0 };
		await writeResultFile(wrapped(result));

		const { code, stderr } = await runScript(resultFile, tripDir);

		expect(code).not.toBe(0);
		expect(stderr).toContain("itinerary.");
		await expect(readdir(tripDir)).rejects.toThrow();
	});

	it("參數不是兩個時印出用法並結束碼非 0", async () => {
		const { code, stderr } = await runScript(resultFile);

		expect(code).not.toBe(0);
		expect(stderr).toContain("用法");
	});

	it("與目前原始碼重新打包的結果一致（改了原始碼要重跑 npm run build:save）", async () => {
		expect(await buildSaveScript()).toBe(
			await readFile(saveScriptFile, "utf8"),
		);
	});

	it("產物不依賴 node_modules：不含對套件的 import 或 require", async () => {
		const source = await readFile(saveScriptFile, "utf8");

		// 非 node: 開頭的 import／require 目標
		expect(source).not.toMatch(/(?:from|require\()\s*["'](?!node:)[^."'/]/);
	});
});

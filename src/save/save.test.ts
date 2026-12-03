import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSaveScript, saveScriptFile } from "./build.js";
import { type FileOps, realOps, SaveFailed, savePlanResult } from "./save.js";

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

	describe("資料夾已有舊檔時", () => {
		const oldFiles = {
			"plan-result.json": "舊的完整結果",
			"requirements.json": "舊的需求",
			"itinerary.json": "舊的行程",
		};

		async function seedOldFiles(): Promise<void> {
			await mkdir(tripDir, { recursive: true });
			for (const [name, content] of Object.entries(oldFiles)) {
				await writeFile(join(tripDir, name), content);
			}
		}

		async function expectUntouched(): Promise<void> {
			expect((await readdir(tripDir)).sort()).toEqual(
				Object.keys(oldFiles).sort(),
			);
			for (const [name, content] of Object.entries(oldFiles)) {
				expect(await readText(name)).toBe(content);
			}
		}

		/** 列出的第幾次呼叫（從 1 起算）丟出錯誤，其餘照常。 */
		function failOnNth<K extends "writeFile" | "rename">(
			key: K,
			...nths: number[]
		): FileOps {
			let calls = 0;
			const original = realOps[key] as (...args: string[]) => Promise<void>;
			return {
				...realOps,
				[key]: async (...args: string[]) => {
					calls += 1;
					if (nths.includes(calls)) throw new Error("模擬寫入失敗");
					return original(...args);
				},
			};
		}

		it("不合格時舊檔原封不動，也沒有暫存檔", async () => {
			await seedOldFiles();
			const result = await readyResult();
			result.itinerary = { formatVersion: 0 };
			await writeResultFile(wrapped(result));

			const outcome = await savePlanResult(resultFile, tripDir);

			expect(outcome.ok).toBe(false);
			await expectUntouched();
		});

		it("寫暫存檔到一半失敗時丟出錯誤，舊檔原封不動，也沒有暫存檔", async () => {
			await seedOldFiles();
			await writeResultFile(wrapped(await readyResult()));

			await expect(
				savePlanResult(resultFile, tripDir, failOnNth("writeFile", 2)),
			).rejects.toThrow("模擬寫入失敗");

			await expectUntouched();
		});

		it("換檔到一半失敗時，已換上的檔案還原成舊檔，也沒有暫存檔或備份", async () => {
			await seedOldFiles();
			await writeResultFile(wrapped(await readyResult()));

			// 每個檔案換檔要 rename 兩次（舊檔備份、暫存檔換上），第 4 次是第二個檔案換上暫存檔
			await expect(
				savePlanResult(resultFile, tripDir, failOnNth("rename", 4)),
			).rejects.toThrow("模擬寫入失敗");

			await expectUntouched();
		});

		it("換檔失敗後還原舊檔也失敗時，錯誤指出舊內容所在的備份檔，不宣稱原樣", async () => {
			await seedOldFiles();
			await writeResultFile(wrapped(await readyResult()));

			// 第 4 次 rename 換上第二個檔案失敗；還原時倒序，第 6 次是把 plan-result.json 的備份換回去
			const error = await savePlanResult(
				resultFile,
				tripDir,
				failOnNth("rename", 4, 6),
			).catch((caught: unknown) => caught);

			expect(error).toBeInstanceOf(SaveFailed);
			const backup = join(tripDir, `.plan-result.json.${process.pid}.bak`);
			expect((error as SaveFailed).stranded).toEqual([backup]);
			expect(await readFile(backup, "utf8")).toBe("舊的完整結果");
		});

		it("同名的備份檔是上次留下的、這次備份就失敗時，不拿過期的備份蓋掉舊檔", async () => {
			await seedOldFiles();
			const stale = join(tripDir, `.plan-result.json.${process.pid}.bak`);
			await writeFile(stale, "過期的備份");
			await writeResultFile(wrapped(await readyResult()));

			// 第 1 次 rename 是把 plan-result.json 備份起來
			await expect(
				savePlanResult(resultFile, tripDir, failOnNth("rename", 1)),
			).rejects.toThrow("模擬寫入失敗");

			expect(await readText("plan-result.json")).toBe("舊的完整結果");
			expect(await readText("itinerary.json")).toBe(oldFiles["itinerary.json"]);
		});

		it("目標路徑上已有同名資料夾時丟出錯誤，舊檔原封不動，也沒有暫存檔", async () => {
			await seedOldFiles();
			await rm(join(tripDir, "itinerary.json"));
			await mkdir(join(tripDir, "itinerary.json"));
			await writeResultFile(wrapped(await readyResult()));

			await expect(savePlanResult(resultFile, tripDir)).rejects.toThrow(
				"itinerary.json",
			);

			expect((await readdir(tripDir)).sort()).toEqual([
				"itinerary.json",
				"plan-result.json",
				"requirements.json",
			]);
			expect(await readText("plan-result.json")).toBe("舊的完整結果");
			expect(await readText("requirements.json")).toBe("舊的需求");
		});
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

	it("寫入失敗時結束碼 1，stderr 印出原因而不是 stack", async () => {
		await writeResultFile(wrapped(await readyResult()));
		await mkdir(workDir, { recursive: true });
		const blocker = join(workDir, "not-a-dir");
		await writeFile(blocker, "x");

		const { code, stderr } = await runScript(resultFile, join(blocker, "trip"));

		expect(code).toBe(1);
		expect(stderr).toContain("寫檔失敗");
		expect(stderr).not.toMatch(/\n\s+at /);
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

		// import／export ... from、副作用 import "x"、動態 import("x")、require("x") 的目標是套件裸名（不以 . / node: 開頭）
		expect(source).not.toMatch(
			/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["'](?!node:)[^."'/]/,
		);
	});
});

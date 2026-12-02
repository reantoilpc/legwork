import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const script = join(repoRoot, "scripts/build-site.mjs");

let workDir: string;

beforeEach(async () => {
	workDir = await mkdtemp(join(tmpdir(), "legwork-site-cli-"));
});

afterEach(async () => {
	await rm(workDir, { recursive: true, force: true });
});

async function buildSiteCommand(...args: string[]) {
	try {
		const { stdout, stderr } = await run(process.execPath, [script, ...args]);
		return { code: 0, stdout, stderr };
	} catch (error) {
		const failed = error as { code: number; stdout: string; stderr: string };
		return failed;
	}
}

describe("建置指令", () => {
	it("以範例行程資料建置成功", async () => {
		const outDir = join(workDir, "site");

		const result = await buildSiteCommand(
			join(repoRoot, "fixtures/contracts/itinerary/valid/tokyo-family.json"),
			outDir,
		);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain(join(outDir, "index.html"));
		expect(await readFile(join(outDir, "index.html"), "utf8")).toContain(
			"東京親子賞櫻",
		);
	});

	it("行程資料不合格時以非零結束碼失敗，並印出欄位路徑", async () => {
		const input = join(workDir, "bad.json");
		await writeFile(input, JSON.stringify({ formatVersion: 1 }));

		const result = await buildSiteCommand(input, join(workDir, "site"));

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("formatVersion");
	});

	it("缺少參數時印出用法", async () => {
		const result = await buildSiteCommand();

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(
			"用法：npm run build:site -- <行程資料.json> <輸出目錄>",
		);
	});
});

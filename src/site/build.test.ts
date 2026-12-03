import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./build.js";

const fixturesDir = join(
	import.meta.dirname,
	"../../fixtures/contracts/itinerary",
);

let workDir: string;

beforeEach(async () => {
	workDir = await mkdtemp(join(tmpdir(), "legwork-site-"));
});

afterEach(async () => {
	await rm(workDir, { recursive: true, force: true });
});

async function writeInvalidFixture(name: string): Promise<string> {
	const fixture = JSON.parse(
		await readFile(join(fixturesDir, "invalid", name), "utf8"),
	) as { document: unknown };
	const input = join(workDir, name);
	await writeFile(input, JSON.stringify(fixture.document));
	return input;
}

describe("建置行程網站", () => {
	it("以範例行程資料建置出首頁", async () => {
		const outDir = join(workDir, "site");

		await buildSite(join(fixturesDir, "valid/tokyo-family.json"), outDir);

		expect(await readdir(outDir)).toEqual(["index.html"]);
		const html = await readFile(join(outDir, "index.html"), "utf8");
		// 檔案以 doctype 宣告開頭
		expect(html).toMatch(/^<!doctype html>/);
		expect(html).toContain("上野動物園");
	});

	it("行程資料不符合格式時建置失敗，指出欄位路徑，且不產生任何頁面", async () => {
		const input = await writeInvalidFixture("end-before-start.json");
		const outDir = join(workDir, "site");

		await expect(buildSite(input, outDir)).rejects.toThrow(
			// 錯誤訊息含出錯的欄位路徑與原因
			/days\.0\.timeline\.0\.end：結束時間早於開始時間/,
		);
		// 輸出目錄不存在的錯誤碼
		await expect(readdir(outDir)).rejects.toThrow(/ENOENT/);
	});

	it("檔案不是 JSON 時建置失敗並指出是哪個檔案", async () => {
		const input = join(workDir, "broken.json");
		await writeFile(input, "{ not json");

		await expect(buildSite(input, join(workDir, "site"))).rejects.toThrow(
			// 錯誤訊息含檔名與「不是有效的 JSON」
			/broken\.json 不是有效的 JSON/,
		);
	});
});

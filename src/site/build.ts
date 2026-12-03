import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type ContractIssue, validate } from "../contracts/index.js";
import { renderSite } from "./render.js";

/**
 * 讀取行程資料檔、驗證後把所有頁面寫進輸出目錄。
 * 資料不合格時丟出錯誤並列出每個欄位路徑，且不寫入任何檔案。
 */
export async function buildSite(
	itineraryFile: string,
	outDir: string,
): Promise<string[]> {
	const result = validate("itinerary", await readJson(itineraryFile));
	if (!result.ok) {
		throw new Error(
			`${itineraryFile} 不符合行程資料格式：\n${result.issues.map(formatIssue).join("\n")}`,
		);
	}

	const pages = renderSite(result.value);
	const written: string[] = [];
	for (const page of pages) {
		const file = join(outDir, page.path);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, page.html);
		written.push(file);
	}
	return written;
}

async function readJson(file: string): Promise<unknown> {
	const text = await readFile(file, "utf8");
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(
			`${file} 不是有效的 JSON：${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

function formatIssue(issue: ContractIssue): string {
	return `- ${issue.path || "（根層級）"}：${issue.message}`;
}

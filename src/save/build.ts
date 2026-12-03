import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const saveScriptFile = fileURLToPath(
	new URL(
		"../../.claude/skills/legwork/scripts/save-plan-result.mjs",
		import.meta.url,
	),
);

const entryFile = fileURLToPath(new URL("./entry.ts", import.meta.url));

// esbuild 寫進產物的來源路徑註解相對於工作目錄，固定為 repo 根目錄，從哪裡執行都產生同一份檔案
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** 產生 `save-plan-result.mjs` 的完整內容；zod 一起打包，資料 repo 不需要 node_modules。 */
export async function buildSaveScript(): Promise<string> {
	const result = await build({
		absWorkingDir: repoRoot,
		entryPoints: [entryFile],
		bundle: true,
		write: false,
		format: "esm",
		platform: "node",
		target: "node22",
		legalComments: "none",
		charset: "utf8",
	});
	const [output] = result.outputFiles;
	if (!output) throw new Error("esbuild 沒有產出任何檔案");
	return output.text;
}

export async function writeSaveScript(): Promise<void> {
	await writeFile(saveScriptFile, await buildSaveScript());
}

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bundleToText } from "../build/bundle.ts";

export const saveScriptFile = fileURLToPath(
	new URL(
		"../../.claude/skills/legwork/scripts/save-plan-result.mjs",
		import.meta.url,
	),
);

const entryFile = fileURLToPath(new URL("./entry.ts", import.meta.url));

/** 產生 `save-plan-result.mjs` 的完整內容；zod 一起打包，資料 repo 不需要 node_modules。 */
export async function buildSaveScript(): Promise<string> {
	return bundleToText({
		entryPoints: [entryFile],
		format: "esm",
		platform: "node",
	});
}

export async function writeSaveScript(): Promise<void> {
	await writeFile(saveScriptFile, await buildSaveScript());
}

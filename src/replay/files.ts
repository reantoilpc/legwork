import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReplayData } from "./check.js";

export const casesDir = fileURLToPath(
	new URL("../../evals/replay/cases/", import.meta.url),
);

/** 回歸一律用工作目錄裡目前的套件，案例不存套件快照。 */
export const packFile = fileURLToPath(
	new URL("../../.claude/skills/legwork/packs/travel.json", import.meta.url),
);

/** 讀目前的套件與全部案例檔；鍵為檔名（不含 .json），依檔名排序。 */
export async function readReplayInputs(): Promise<ReplayData> {
	const names = (await readdir(casesDir))
		.filter((name) => name.endsWith(".json"))
		.sort();
	const cases: Record<string, unknown> = {};
	for (const name of names) {
		cases[name.slice(0, -".json".length)] = JSON.parse(
			await readFile(join(casesDir, name), "utf8"),
		);
	}
	return {
		pack: JSON.parse(await readFile(packFile, "utf8")),
		cases,
	};
}

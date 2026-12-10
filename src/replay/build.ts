import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleToText } from "../build/bundle.ts";
import { stripZodRandomString } from "../build/strip-zod-random.ts";
import { bulletList } from "./bullet-list.ts";
import type { ReplayData } from "./check.ts";
import { readReplayInputs } from "./files.ts";

export const replayWorkflowFile = fileURLToPath(
	new URL("../../.claude/workflows/legwork-replay.js", import.meta.url),
);

const checkFile = fileURLToPath(new URL("./check.ts", import.meta.url));
const entryFile = fileURLToPath(new URL("./entry.ts", import.meta.url));

// Workflow 只接受純字面的 meta；phases 要與 AgentOptions.phase 用到的值一致
const meta = `export const meta = {
	name: "legwork-replay",
	description: "Legwork 回歸案例：以目前的提示詞與套件重放固定輸入，用程式判定結果",
	whenToUse: "改了審核或統整的提示詞、審核標準後，要確認過去實跑發現的失敗不再發生時使用",
	phases: [{ title: "Review" }, { title: "Integrate" }],
};
`;

/**
 * 直接以 node 執行本檔時，src 裡的 `./x.js` 對應不到 `./x.ts`，所以檢查用的模組先以 esbuild 打包再載入。
 */
async function replayDataProblems(data: ReplayData): Promise<string[]> {
	const text = await bundleToText({
		entryPoints: [checkFile],
		format: "esm",
		platform: "node",
	});
	const { checkReplayData } = (await import(
		`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`
	)) as typeof import("./check.ts");
	const checked = checkReplayData(data);
	return checked.ok ? [] : checked.problems;
}

/**
 * 產生 `.claude/workflows/legwork-replay.js` 的完整內容。
 * 套件與案例檔在建置時內嵌，所以每次執行測的都是建置當下的工作目錄。
 */
export async function buildReplayWorkflow(): Promise<string> {
	const data = await readReplayInputs();
	const problems = await replayDataProblems(data);
	if (problems.length > 0) {
		throw new Error(`案例檔不合格：\n${bulletList(problems)}`);
	}
	const bundle = await bundleToText({
		entryPoints: [entryFile],
		format: "iife",
		globalName: "Replay",
		platform: "neutral",
		mainFields: ["module", "main"],
		plugins: [stripZodRandomString],
	});
	const invocation = `const data = ${JSON.stringify(data)};
return await Replay.main({ agent, parallel, log }, args, data);
`;
	return `${meta}\n${bundle}\n${invocation}`;
}

export async function writeReplayWorkflow(): Promise<void> {
	await mkdir(dirname(replayWorkflowFile), { recursive: true });
	await writeFile(replayWorkflowFile, await buildReplayWorkflow());
}

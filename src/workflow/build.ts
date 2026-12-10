import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bundleToText } from "../build/bundle.ts";
import { stripZodRandomString } from "../build/strip-zod-random.ts";

export const workflowFile = fileURLToPath(
	new URL("../../.claude/workflows/legwork-plan.js", import.meta.url),
);

const entryFile = fileURLToPath(new URL("./entry.ts", import.meta.url));

// Workflow 只接受純字面的 meta，所以整段以固定字串寫出；phases 要與 AgentOptions.phase 用到的值一致
const meta = `export const meta = {
	name: "legwork-plan",
	description: "Legwork 規劃引擎：研究、審核並統整成行程",
	whenToUse: "需求清單與領域套件都已確認，要開始研究與統整時使用",
	phases: [{ title: "Research" }, { title: "Integrate" }],
};
`;

const invocation = `return await Legwork.main({ agent, parallel, log }, args);
`;

/** 產生 `.claude/workflows/legwork-plan.js` 的完整內容。 */
export async function buildWorkflow(): Promise<string> {
	const bundle = await bundleToText({
		entryPoints: [entryFile],
		format: "iife",
		globalName: "Legwork",
		platform: "neutral",
		mainFields: ["module", "main"],
		plugins: [stripZodRandomString],
	});
	return `${meta}\n${bundle}\n${invocation}`;
}

export async function writeWorkflow(): Promise<void> {
	await writeFile(workflowFile, await buildWorkflow());
}

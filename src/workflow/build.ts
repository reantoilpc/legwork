import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";

export const workflowFile = fileURLToPath(
	new URL("../../.claude/workflows/legwork-plan.js", import.meta.url),
);

const entryFile = fileURLToPath(new URL("./entry.ts", import.meta.url));

// esbuild 寫進產物的來源路徑註解相對於工作目錄，固定為 repo 根目錄，從哪裡執行都產生同一份檔案
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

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

/**
 * zod 的 util 以命名空間物件被引用，esbuild 無法搖掉其中沒用到的 randomString，
 * 而它呼叫的 Math.random 在 Workflow 會丟例外。zod 內部沒有呼叫它，所以改成直接丟錯；
 * zod 升版後找不到這段時讓建置失敗，逼人重新確認。
 */
const stripZodRandomString: Plugin = {
	name: "strip-zod-random-string",
	setup(pluginBuild) {
		// 符合 zod/v4/core/util.js（兼容 Windows 路徑分隔符）
		pluginBuild.onLoad(
			{ filter: /zod[\\/]v4[\\/]core[\\/]util\.js$/ },
			async (args) => {
				const source = await readFile(args.path, "utf8");
				const call = "Math.random()";
				if (source.split(call).length !== 2) {
					throw new Error(
						`${args.path} 裡的 ${call} 不是剛好一處，請重新確認 zod 是否有其他地方讀亂數`,
					);
				}
				return {
					contents: source.replace(
						call,
						'(() => { throw new Error("Workflow 不支援讀取亂數"); })()',
					),
					loader: "js",
				};
			},
		);
	},
};

/** 產生 `.claude/workflows/legwork-plan.js` 的完整內容。 */
export async function buildWorkflow(): Promise<string> {
	const result = await build({
		absWorkingDir: repoRoot,
		entryPoints: [entryFile],
		bundle: true,
		write: false,
		format: "iife",
		globalName: "Legwork",
		platform: "neutral",
		mainFields: ["module", "main"],
		target: "node22",
		legalComments: "none",
		charset: "utf8",
		plugins: [stripZodRandomString],
	});
	const [output] = result.outputFiles;
	if (!output) throw new Error("esbuild 沒有產出任何檔案");
	return `${meta}\n${output.text}\n${invocation}`;
}

export async function writeWorkflow(): Promise<void> {
	await writeFile(workflowFile, await buildWorkflow());
}

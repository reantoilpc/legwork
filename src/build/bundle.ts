import { fileURLToPath } from "node:url";
import { type BuildOptions, build } from "esbuild";

// esbuild 寫進產物的來源路徑註解相對於工作目錄，固定為 repo 根目錄，從哪裡執行都產生同一份檔案
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** 以固定的共用選項打包並回傳產物文字；format、platform 等差異由呼叫端的選項指定。 */
export async function bundleToText(
	options: BuildOptions & { entryPoints: string[] },
): Promise<string> {
	const result = await build({
		absWorkingDir: repoRoot,
		bundle: true,
		write: false,
		target: "node22",
		legalComments: "none",
		charset: "utf8",
		...options,
	});
	const [output] = result.outputFiles ?? [];
	if (!output) throw new Error("esbuild 沒有產出任何檔案");
	return output.text;
}

import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";

/**
 * zod 的 util 以命名空間物件被引用，esbuild 無法搖掉其中沒用到的 randomString，
 * 而它呼叫的 Math.random 在 Workflow 會丟例外。zod 內部沒有呼叫它，所以改成直接丟錯；
 * zod 升版後找不到這段時讓建置失敗，逼人重新確認。
 */
export const stripZodRandomString: Plugin = {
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

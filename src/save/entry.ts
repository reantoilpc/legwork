import { savePlanResult } from "./save.js";

const usage = "用法：node save-plan-result.mjs <Workflow 結果檔> <旅行資料夾>";

const [resultFile, tripDir, ...rest] = process.argv.slice(2);
if (!resultFile || !tripDir || rest.length > 0) {
	console.error(usage);
	process.exitCode = 2;
} else {
	try {
		const outcome = await savePlanResult(resultFile, tripDir);
		if (outcome.ok) {
			console.log(`status：${outcome.status}`);
			for (const name of outcome.written)
				console.log(`已寫入 ${tripDir}/${name}`);
		} else {
			console.error("規劃結果不合格，沒有寫入任何檔案：");
			for (const problem of outcome.problems) console.error(`- ${problem}`);
			process.exitCode = 1;
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		console.error(`寫檔失敗，原有檔案維持原樣：${reason}`);
		process.exitCode = 1;
	}
}

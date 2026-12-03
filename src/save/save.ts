import {
	lstat,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { type ContractIssue, validate } from "../contracts/index.js";
import type { PlanResult } from "../engine/plan.js";

type PlanStatus = PlanResult["status"];

/** 引擎新增或移除狀態時，這個物件少列或多列都會在編譯期報錯。 */
const statusFlags = {
	ready: true,
	"needs-owner-input": true,
	"needs-owner-decision": true,
	"agent-limit-reached": true,
} satisfies Record<PlanStatus, true>;

function isPlanStatus(value: unknown): value is PlanStatus {
	return typeof value === "string" && Object.hasOwn(statusFlags, value);
}

export type SaveOutcome =
	| { ok: true; status: PlanStatus; written: string[] }
	| { ok: false; problems: string[] };

/** 寫檔用到的檔案操作；測試可以替換來模擬寫入失敗。 */
export interface FileOps {
	writeFile: (path: string, data: string) => Promise<void>;
	rename: (from: string, to: string) => Promise<void>;
	rm: (path: string) => Promise<void>;
}

const realOps: FileOps = {
	writeFile: (path, data) => writeFile(path, data),
	rename,
	rm: (path) => rm(path, { force: true }),
};

/**
 * 把 Workflow 的規劃結果寫進旅行資料夾：全部驗證通過才寫，任何一項不合格就一個檔案都不寫；
 * 寫入中途失敗也不留下新舊混雜，原有檔案維持原樣。
 * ready 以外的狀態不寫也不刪 itinerary.json，保留上一版行程。
 */
export async function savePlanResult(
	resultFile: string,
	tripDir: string,
	ops: FileOps = realOps,
): Promise<SaveOutcome> {
	const loaded = await loadResult(resultFile);
	if (!loaded.ok) return loaded;
	const result = loaded.result;

	const problems: string[] = [];
	const status = isPlanStatus(result.status) ? result.status : undefined;
	if (!status) {
		problems.push(
			`status：必須是 ${Object.keys(statusFlags).join("、")} 其中之一，目前是 ${JSON.stringify(result.status)}`,
		);
	}
	const requirements = validate("requirements", result.requirements);
	if (!requirements.ok) {
		problems.push(...issueLines("requirements", requirements.issues));
	}
	if (status === "ready") {
		const itinerary = validate("itinerary", result.itinerary);
		if (!itinerary.ok) {
			problems.push(...issueLines("itinerary", itinerary.issues));
		}
	}
	if (problems.length > 0 || !status) return { ok: false, problems };

	const files: [string, unknown][] = [
		["plan-result.json", result],
		["requirements.json", result.requirements],
	];
	if (status === "ready") files.push(["itinerary.json", result.itinerary]);
	const names = files.map(([name]) => name);
	await mkdir(tripDir, { recursive: true });
	await replaceAll(
		tripDir,
		files.map(([name, content]) => ({
			name,
			text: `${JSON.stringify(content, null, "\t")}\n`,
		})),
		ops,
	);
	return { ok: true, status, written: names };
}

/**
 * 全有或全無：先把所有內容寫成同資料夾的暫存檔，全部成功才逐一換上；
 * 換檔途中失敗就把已換上的還原成舊檔，任何失敗都清掉暫存檔與備份。
 */
async function replaceAll(
	dir: string,
	files: { name: string; text: string }[],
	ops: FileOps,
): Promise<void> {
	for (const { name } of files) {
		const existing = await lstat(join(dir, name)).catch(() => undefined);
		if (existing && !existing.isFile()) {
			throw new Error(`${join(dir, name)} 已存在但不是檔案，沒有寫入任何檔案`);
		}
	}
	const tempOf = (name: string) => join(dir, `.${name}.${process.pid}.tmp`);
	const backupOf = (name: string) => join(dir, `.${name}.${process.pid}.bak`);
	const temps: string[] = [];
	const backups: { name: string; replaced: boolean }[] = [];
	try {
		for (const { name, text } of files) {
			temps.push(tempOf(name));
			await ops.writeFile(tempOf(name), text);
		}
		for (const { name } of files) {
			const target = join(dir, name);
			const hadOld = await exists(target);
			const entry = { name, replaced: false };
			backups.push(entry);
			if (hadOld) await ops.rename(target, backupOf(name));
			await ops.rename(tempOf(name), target);
			entry.replaced = true;
		}
	} catch (error) {
		for (const { name, replaced } of backups.reverse()) {
			const target = join(dir, name);
			const hasBackup = await exists(backupOf(name));
			if (hasBackup) {
				await ops.rm(target).catch(() => {});
				await ops.rename(backupOf(name), target).catch(() => {});
			} else if (replaced) {
				await ops.rm(target).catch(() => {});
			}
		}
		throw error;
	} finally {
		await Promise.all(temps.map((path) => ops.rm(path).catch(() => {})));
	}
	await Promise.all(
		files.map(({ name }) => ops.rm(backupOf(name)).catch(() => {})),
	);
}

async function exists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

type Loaded =
	| { ok: true; result: Record<string, unknown> }
	| { ok: false; problems: string[] };

/** 結果檔可以是背景任務的輸出（規劃結果在 `.result`），也可以直接就是規劃結果。 */
async function loadResult(resultFile: string): Promise<Loaded> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(resultFile, "utf8"));
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { ok: false, problems: [`無法讀取 ${resultFile}：${reason}`] };
	}
	const result =
		isRecord(parsed) && isRecord(parsed.result) ? parsed.result : parsed;
	if (!isRecord(result)) {
		return { ok: false, problems: ["結果檔的內容不是 JSON 物件"] };
	}
	return { ok: true, result };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issueLines(field: string, issues: ContractIssue[]): string[] {
	return issues.map(
		({ path, message }) => `${path ? `${field}.${path}` : field}：${message}`,
	);
}

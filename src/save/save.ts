import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ContractIssue, validate } from "../contracts/index.js";

const knownStatuses = [
	"ready",
	"needs-owner-input",
	"needs-owner-decision",
	"agent-limit-reached",
];

export type SaveOutcome =
	| { ok: true; status: string; written: string[] }
	| { ok: false; problems: string[] };

/**
 * 把 Workflow 的規劃結果寫進旅行資料夾：全部驗證通過才寫，任何一項不合格就一個檔案都不寫。
 * ready 以外的狀態不寫也不刪 itinerary.json，保留上一版行程。
 */
export async function savePlanResult(
	resultFile: string,
	tripDir: string,
): Promise<SaveOutcome> {
	const loaded = await loadResult(resultFile);
	if (!loaded.ok) return loaded;
	const result = loaded.result;

	const problems: string[] = [];
	const status = typeof result.status === "string" ? result.status : undefined;
	if (!status || !knownStatuses.includes(status)) {
		problems.push(
			`status：必須是 ${knownStatuses.join("、")} 其中之一，目前是 ${JSON.stringify(result.status)}`,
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
		...(status === "ready"
			? [["itinerary.json", result.itinerary] as [string, unknown]]
			: []),
	];
	await mkdir(tripDir, { recursive: true });
	for (const [name, content] of files) {
		await writeFile(
			join(tripDir, name),
			`${JSON.stringify(content, null, "\t")}\n`,
		);
	}
	return { ok: true, status, written: files.map(([name]) => name) };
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

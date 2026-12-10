import { formatIssue, validate } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import { checkCaseFiles, type ReplayCase } from "./case.js";

/** 建置時嵌進 Workflow 的資料：目前的套件與全部案例檔（鍵為檔名，不含 .json）。 */
export interface ReplayData {
	pack: unknown;
	cases: Record<string, unknown>;
}

export type CheckedData =
	| { ok: true; pack: PackDefinition; cases: Record<string, ReplayCase> }
	| { ok: false; problems: string[] };

/** 套件要合格，案例要合格且對得上套件；一次列出所有問題。 */
export function checkReplayData(data: ReplayData): CheckedData {
	const pack = validate("pack", data.pack);
	if (!pack.ok) {
		return {
			ok: false,
			problems: pack.issues.map((issue) => `套件 ${formatIssue(issue)}`),
		};
	}
	const cases = checkCaseFiles(data.cases, pack.value);
	return cases.ok ? { ok: true, pack: pack.value, cases: cases.cases } : cases;
}

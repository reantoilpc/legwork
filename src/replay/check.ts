import { validate } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import { caseFileProblems } from "./case.js";

/** 建置時嵌進 Workflow 的資料：目前的套件與全部案例檔（鍵為檔名，不含 .json）。 */
export interface ReplayData {
	pack: unknown;
	cases: Record<string, unknown>;
}

export type CheckedData =
	| { ok: true; pack: PackDefinition }
	| { ok: false; problems: string[] };

/** 套件要合格，案例要合格且對得上套件；一次列出所有問題。 */
export function checkReplayData(data: ReplayData): CheckedData {
	const pack = validate("pack", data.pack);
	if (!pack.ok) {
		return {
			ok: false,
			problems: pack.issues.map(
				(issue) => `套件 ${issue.path || "（根層級）"}：${issue.message}`,
			),
		};
	}
	const problems = caseFileProblems(data.cases, pack.value);
	return problems.length > 0
		? { ok: false, problems }
		: { ok: true, pack: pack.value };
}

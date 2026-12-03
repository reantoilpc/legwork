import * as z from "zod";
import { IntegrationResult } from "./integration.js";
import { Itinerary } from "./itinerary.js";
import { PackDefinition } from "./pack.js";
import { RequirementList } from "./requirements.js";
import { ResearchResult } from "./research.js";
import { TodoProgress } from "./todo-progress.js";
import { ReviewVerdict } from "./verdict.js";

const contracts = {
	requirements: RequirementList,
	pack: PackDefinition,
	research: ResearchResult,
	verdict: ReviewVerdict,
	itinerary: Itinerary,
	todoProgress: TodoProgress,
	integration: IntegrationResult,
} satisfies Record<string, z.ZodType>;

export type ContractKind = keyof typeof contracts;
type ContractOf<K extends ContractKind> = z.infer<(typeof contracts)[K]>;

export const contractKinds = Object.keys(contracts) as ContractKind[];

export interface ContractIssue {
	/** 以點串起的欄位路徑，例如 `days.0.timeline.2.cost`；根層級為空字串。 */
	path: string;
	message: string;
}

/** 單一問題的「欄位路徑：訊息」，根層級以（根層級）表示。 */
export function formatIssue(issue: ContractIssue): string {
	return `${issue.path === "" ? "（根層級）" : issue.path}：${issue.message}`;
}

/** 每個問題一行「- 欄位路徑：訊息」。 */
export function formatIssueList(issues: ContractIssue[]): string {
	return issues.map((issue) => `- ${formatIssue(issue)}`).join("\n");
}

export type ValidationResult<K extends ContractKind> =
	| { ok: true; value: ContractOf<K> }
	| { ok: false; issues: ContractIssue[] };

export function validate<K extends ContractKind>(
	kind: K,
	data: unknown,
): ValidationResult<K> {
	const result = contracts[kind].safeParse(data);
	if (result.success) {
		return { ok: true, value: result.data as ContractOf<K> };
	}
	return { ok: false, issues: result.error.issues.flatMap(toContractIssues) };
}

export interface WorkflowSchema {
	type: "object";
	properties: Record<string, unknown>;
	required?: string[];
	[keyword: string]: unknown;
}

/**
 * 轉成 Workflow `agent({ schema })` 可用的 JSON Schema。
 * 跨欄位規則（id 唯一、已查證須附來源等）無法以 JSON Schema 表達，
 * 拿到 agent 輸出後仍要再呼叫 `validate`。
 */
export function toWorkflowSchema(kind: ContractKind): WorkflowSchema {
	// 實測（#13）：Workflow 的驗證器只認得 draft-07，遇到 2020-12 的 $schema 會拒絕整個 agent 呼叫
	const { $schema: _, ...schema } = z.toJSONSchema(contracts[kind], {
		io: "output",
		target: "draft-07",
	});
	if (schema.type !== "object" || typeof schema.properties !== "object") {
		throw new Error(`${kind} 的根節點不是 object，Workflow 無法使用`);
	}
	return schema as WorkflowSchema;
}

function toContractIssues(issue: z.core.$ZodIssue): ContractIssue[] {
	// 多出的欄位逐一展開成各自的路徑，讓「不該出現的個資欄位」能被精準指出
	if (issue.code === "unrecognized_keys") {
		return issue.keys.map((key) => ({
			path: joinPath([...issue.path, key]),
			message: "格式中沒有這個欄位",
		}));
	}
	return [{ path: joinPath(issue.path), message: issue.message }];
}

function joinPath(path: readonly PropertyKey[]): string {
	return path.map(String).join(".");
}

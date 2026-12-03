import * as z from "zod";
import { Assumption, PlanAssumption } from "../contracts/assumption.js";
import { Id, NonEmptyText, Timestamp } from "../contracts/common.js";
import { type ContractIssue, validate } from "../contracts/index.js";
import {
	type PlanInput,
	type PlanLimits,
	type PlanResult,
	runPlan,
} from "../engine/plan.js";
import type { AgentOptions, PassedItem } from "../engine/research-review.js";
import {
	type AssumptionCorrection,
	type Revision,
	revisionIssues,
} from "../engine/revise.js";

/** Workflow 腳本可用的全域函式中，引擎用得到的部分。 */
export interface WorkflowGlobals {
	agent(prompt: string, options: AgentOptions): Promise<unknown>;
	parallel(thunks: (() => Promise<unknown>)[]): Promise<unknown[]>;
	log(message: string): void;
}

export async function main(
	globals: WorkflowGlobals,
	args: unknown,
): Promise<PlanResult> {
	const { agent, parallel, log } = globals;
	return runPlan(
		{
			agent,
			parallel: <T>(thunks: (() => Promise<T>)[]) =>
				parallel(thunks) as Promise<(T | null)[]>,
			log,
		},
		parseArgs(args),
	);
}

const ArgsShape = z.strictObject({
	requirements: z.unknown(),
	pack: z.unknown(),
	now: Timestamp,
	limits: z
		.strictObject({
			maxRounds: z.number().int().positive().optional(),
			maxAgents: z.number().int().positive().optional(),
			maxIntegrationPasses: z.number().int().positive().optional(),
		} satisfies Record<keyof PlanLimits, z.ZodType>)
		.optional(),
	revise: z.unknown().optional(),
});

/** research 與 verdict 另用契約驗證，才能指出契約內的欄位路徑。 */
const RevisionShape = z.strictObject({
	previous: z.strictObject({
		items: z.array(
			z.strictObject({
				itemId: Id,
				status: z.literal("passed"),
				rounds: z.number().int().positive(),
				research: z.unknown(),
				verdict: z.unknown(),
				assumptions: z.array(Assumption),
				suggestions: z.array(z.strictObject({ id: Id, text: NonEmptyText })),
			} satisfies Record<keyof PassedItem, z.ZodType>),
		),
		assumptions: z.array(PlanAssumption),
	}),
	corrections: z.array(
		z.strictObject({
			assumptionId: Id,
			correction: NonEmptyText,
		} satisfies Record<keyof AssumptionCorrection, z.ZodType>),
	),
});

/** 輸入不合格時一次列出所有問題，在派出任何 agent 之前就停下。 */
function parseArgs(args: unknown): PlanInput {
	const shape = ArgsShape.safeParse(args);
	const fields = (typeof args === "object" && args !== null ? args : {}) as {
		requirements?: unknown;
		pack?: unknown;
	};
	const requirements = validate("requirements", fields.requirements);
	const pack = validate("pack", fields.pack);
	const revision = parseRevision(
		shape.success ? shape.data.revise : undefined,
		pack.ok ? pack.value : undefined,
	);

	if (!shape.success || !requirements.ok || !pack.ok || !revision.ok) {
		const problems = [
			...(shape.success
				? []
				: shape.error.issues.map((issue) =>
						problemLine(issue.path.map(String), issue.message),
					)),
			...(requirements.ok
				? []
				: issueLines("requirements", requirements.issues)),
			...(pack.ok ? [] : issueLines("pack", pack.issues)),
			...(revision.ok ? [] : revision.problems),
		];
		throw new Error(
			`Workflow 輸入不合格：\n${problems.map((p) => `- ${p}`).join("\n")}`,
		);
	}
	return {
		requirements: requirements.value,
		pack: pack.value,
		now: shape.data.now,
		limits: shape.data.limits,
		...(revision.value && { revise: revision.value }),
	};
}

type ParsedRevision =
	| { ok: true; value: Revision | undefined }
	| { ok: false; problems: string[] };

/** pack 不合格時無法比對項目，只檢查格式與契約。 */
function parseRevision(
	raw: unknown,
	pack: PlanInput["pack"] | undefined,
): ParsedRevision {
	if (raw === undefined) return { ok: true, value: undefined };
	const shape = RevisionShape.safeParse(raw);
	if (!shape.success) {
		return {
			ok: false,
			problems: shape.error.issues.map((issue) =>
				problemLine(["revise", ...issue.path.map(String)], issue.message),
			),
		};
	}
	const problems: string[] = [];
	const items = shape.data.previous.items.map((item, index) => {
		const prefix = `revise.previous.items.${index}`;
		const research = validate("research", item.research);
		const verdict = validate("verdict", item.verdict);
		if (!research.ok) {
			problems.push(...issueLines(`${prefix}.research`, research.issues));
		}
		if (!verdict.ok) {
			problems.push(...issueLines(`${prefix}.verdict`, verdict.issues));
		}
		return research.ok && verdict.ok
			? { ...item, research: research.value, verdict: verdict.value }
			: null;
	});
	const value: Revision = {
		...shape.data,
		previous: {
			...shape.data.previous,
			items: items.filter((item) => item !== null),
		},
	};
	if (pack && problems.length === 0) {
		problems.push(
			...revisionIssues(pack, value).map(({ path, message }) =>
				problemLine([path], message),
			),
		);
	}
	return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

function issueLines(field: string, issues: ContractIssue[]): string[] {
	return issues.map(({ path, message }) =>
		problemLine([field, ...(path ? [path] : [])], message),
	);
}

function problemLine(path: string[], message: string): string {
	return `${["args", ...path].join(".")}：${message}`;
}

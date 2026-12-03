import * as z from "zod";
import {
	Assumption,
	PlanAssumption,
	ReviewAssumption,
} from "../contracts/assumption.js";
import { Id, NonEmptyText, Timestamp } from "../contracts/common.js";
import { type ContractIssue, validate } from "../contracts/index.js";
import {
	type PlanInput,
	type PlanLimits,
	type PlanResult,
	resumeWithRevisionMessage,
	runPlan,
} from "../engine/plan.js";
import type { AgentOptions, PassedItem } from "../engine/research-review.js";
import { type Resume, resumeIssues } from "../engine/resume.js";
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
	resume: z.unknown().optional(),
});

/** research 與 verdict 另用契約驗證，才能指出契約內的欄位路徑。 */
const PassedItemShape = z.strictObject({
	itemId: Id,
	status: z.literal("passed"),
	rounds: z.number().int().positive(),
	researchedAt: Timestamp,
	research: z.unknown(),
	verdict: z.unknown(),
	assumptions: z.array(ReviewAssumption),
	suggestions: z.array(Assumption),
} satisfies Record<keyof PassedItem, z.ZodType>);

const RevisionShape = z.strictObject({
	previous: z.strictObject({
		items: z.array(PassedItemShape),
		assumptions: z.array(PlanAssumption),
	}),
	corrections: z.array(
		z.strictObject({
			assumptionId: Id,
			correction: NonEmptyText,
		} satisfies Record<keyof AssumptionCorrection, z.ZodType>),
	),
});

/** requirements 另用契約驗證，才能指出契約內的欄位路徑。 */
const ResumeShape = z.strictObject({
	requirements: z.unknown(),
	items: z.array(PassedItemShape),
} satisfies Record<keyof Resume, z.ZodType>);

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
	const resume = parseResume(
		shape.success ? shape.data.resume : undefined,
		pack.ok && shape.success
			? { pack: pack.value, now: shape.data.now }
			: undefined,
	);
	const exclusive =
		shape.success &&
		shape.data.resume !== undefined &&
		shape.data.revise !== undefined
			? [problemLine(["resume"], resumeWithRevisionMessage)]
			: [];

	if (
		!shape.success ||
		!requirements.ok ||
		!pack.ok ||
		!revision.ok ||
		!resume.ok ||
		exclusive.length > 0
	) {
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
			...(resume.ok ? [] : resume.problems),
			...exclusive,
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
		...(resume.value && { resume: resume.value }),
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
	const items = parsePassedItems(
		shape.data.previous.items,
		"revise.previous.items",
	);
	const problems = [...items.problems];
	const value: Revision = {
		...shape.data,
		previous: { ...shape.data.previous, items: items.value },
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

type ParsedResume =
	| { ok: true; value: Resume | undefined }
	| { ok: false; problems: string[] };

/** pack 或 now 不合格時無法比對項目與時間，只檢查格式與契約。 */
function parseResume(
	raw: unknown,
	context: { pack: PlanInput["pack"]; now: string } | undefined,
): ParsedResume {
	if (raw === undefined) return { ok: true, value: undefined };
	const shape = ResumeShape.safeParse(raw);
	if (!shape.success) {
		return {
			ok: false,
			problems: shape.error.issues.map((issue) =>
				problemLine(["resume", ...issue.path.map(String)], issue.message),
			),
		};
	}
	const requirements = validate("requirements", shape.data.requirements);
	const items = parsePassedItems(shape.data.items, "resume.items");
	const problems = [
		...(requirements.ok
			? []
			: issueLines("resume.requirements", requirements.issues)),
		...items.problems,
	];
	if (!requirements.ok || problems.length > 0) return { ok: false, problems };
	const value: Resume = {
		requirements: requirements.value,
		items: items.value,
	};
	if (context) {
		problems.push(
			...resumeIssues(context.pack, context.now, value).map(
				({ path, message }) => problemLine([path], message),
			),
		);
	}
	return problems.length > 0 ? { ok: false, problems } : { ok: true, value };
}

/** 驗證每個項目的 research 與 verdict 契約；不合格的項目不放進 value。 */
function parsePassedItems(
	items: z.infer<typeof PassedItemShape>[],
	field: string,
): { value: PassedItem[]; problems: string[] } {
	const parsed = items.map((item, index) => {
		const prefix = `${field}.${index}`;
		const research = validate("research", item.research);
		const verdict = validate("verdict", item.verdict);
		return {
			value:
				research.ok && verdict.ok
					? [{ ...item, research: research.value, verdict: verdict.value }]
					: [],
			problems: [
				...(research.ok
					? []
					: issueLines(`${prefix}.research`, research.issues)),
				...(verdict.ok ? [] : issueLines(`${prefix}.verdict`, verdict.issues)),
			],
		};
	});
	return {
		value: parsed.flatMap(({ value }) => value),
		problems: parsed.flatMap(({ problems }) => problems),
	};
}

function issueLines(field: string, issues: ContractIssue[]): string[] {
	return issues.map(({ path, message }) =>
		problemLine([field, ...(path ? [path] : [])], message),
	);
}

function problemLine(path: string[], message: string): string {
	return `${["args", ...path].join(".")}：${message}`;
}

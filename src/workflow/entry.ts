import * as z from "zod";
import { Timestamp } from "../contracts/common.js";
import { type ContractIssue, validate } from "../contracts/index.js";
import {
	type PlanInput,
	type PlanLimits,
	type PlanResult,
	runPlan,
} from "../engine/plan.js";
import type { AgentOptions } from "../engine/research-review.js";

/** Workflow 腳本可用的全域函式中，引擎用得到的部分。 */
export interface WorkflowGlobals {
	agent(prompt: string, options: AgentOptions): Promise<unknown>;
	parallel(thunks: (() => Promise<unknown>)[]): Promise<unknown[]>;
	log(message: string): void;
	phase(title: string): void;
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

	if (!shape.success || !requirements.ok || !pack.ok) {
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

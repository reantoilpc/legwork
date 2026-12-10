import * as z from "zod";
import { Id } from "../contracts/common.js";
import { formatIssueList, toContractIssues } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { WorkflowRuntime } from "../engine/research-review.js";
import { bulletList } from "./bullet-list.js";
import { manualNotes, type ReplayCase } from "./case.js";
import { checkReplayData, type ReplayData } from "./check.js";
import { judgeRun } from "./judge.js";
import { replayRequest } from "./request.js";

/** `agent-failed` 也包含 agent 被中止；`output` 是 agent 的原始輸出。 */
export type RunReport = { run: number } & (
	| { status: "passed"; output: unknown }
	| { status: "failed"; failures: string[]; output: unknown }
	| { status: "invalid-format"; reason: string; output: unknown }
	| { status: "agent-failed"; reason: string; output: null }
);

export interface CaseReport {
	caseId: string;
	title: string;
	stage: ReplayCase["stage"];
	runs: number;
	passes: number;
	manual: string[];
	results: RunReport[];
}

export interface ReplayResult {
	cases: CaseReport[];
	agents: number;
}

const ArgsShape = z.strictObject({
	cases: z.array(Id).min(1).optional(),
	runs: z.number().int().positive().optional(),
});

/** 輸入、套件與案例不合格時在派出任何 agent 之前就丟錯。 */
export async function runReplay(
	runtime: Pick<WorkflowRuntime, "agent" | "parallel" | "log">,
	data: ReplayData,
	args: unknown,
): Promise<ReplayResult> {
	const parsedArgs = ArgsShape.safeParse(args ?? {});
	if (!parsedArgs.success) {
		const issues = parsedArgs.error.issues
			.flatMap(toContractIssues)
			.map((issue) => ({
				...issue,
				path: issue.path === "" ? "args" : `args.${issue.path}`,
			}));
		throw new Error(`Workflow 輸入不合格：\n${formatIssueList(issues)}`);
	}
	const checked = checkReplayData(data);
	if (!checked.ok) {
		throw new Error(
			`內嵌的套件或案例不合格：\n${bulletList(checked.problems)}`,
		);
	}
	const { pack } = checked;
	const known = Object.keys(data.cases);
	const selected = parsedArgs.data.cases ?? known;
	const duplicated = selected.filter((id, i) => selected.indexOf(id) !== i);
	if (duplicated.length > 0) {
		throw new Error(`案例 id 重複：${[...new Set(duplicated)].join("、")}`);
	}
	const unknownIds = selected.filter((id) => !known.includes(id));
	if (unknownIds.length > 0) {
		throw new Error(
			`不認得的案例 id：${unknownIds.join("、")}；可用的案例：${known.join("、")}`,
		);
	}
	const runs = parsedArgs.data.runs ?? 1;
	const cases = selected.flatMap((id) => checked.cases[id] ?? []);

	const tasks = cases.flatMap((replayCase) =>
		Array.from({ length: runs }, (_, index) => ({
			replayCase,
			run: index + 1,
		})),
	);
	const reports = await runtime.parallel(
		tasks.map(
			({ replayCase, run }) =>
				async () =>
					runOnce(runtime, replayCase, pack, run),
		),
	);
	const results = tasks.map(
		(task, index): RunReport =>
			reports[index] ?? {
				run: task.run,
				status: "agent-failed",
				reason: "這一次被中止",
				output: null,
			},
	);

	const caseResults = cases.map((replayCase): CaseReport => {
		const runResults = tasks.flatMap((task, index) =>
			task.replayCase === replayCase && results[index] ? [results[index]] : [],
		);
		const passes = runResults.filter(
			(result) => result.status === "passed",
		).length;
		const manual = manualNotes(replayCase.expectations);
		runtime.log(
			`${replayCase.id}：${passes}/${runResults.length} 次通過${manual.length > 0 ? `，另有 ${manual.length} 條待人工判讀` : ""}`,
		);
		return {
			caseId: replayCase.id,
			title: replayCase.title,
			stage: replayCase.stage,
			runs: runResults.length,
			passes,
			manual,
			results: runResults,
		};
	});
	return { cases: caseResults, agents: tasks.length };
}

async function runOnce(
	runtime: Pick<WorkflowRuntime, "agent">,
	replayCase: ReplayCase,
	pack: PackDefinition,
	run: number,
): Promise<RunReport> {
	const { prompt, options } = replayRequest(replayCase, pack);
	let output: unknown;
	try {
		output = await runtime.agent(prompt, {
			...options,
			label: `${options.label} 第 ${run} 次`,
		});
	} catch (error) {
		return {
			run,
			status: "agent-failed",
			reason: error instanceof Error ? error.message : String(error),
			output: null,
		};
	}
	const judgement = judgeRun(replayCase, pack, output);
	if (judgement.status === "invalid-format") {
		return {
			run,
			status: "invalid-format",
			reason: judgement.reason,
			output,
		};
	}
	return judgement.failures.length === 0
		? { run, status: "passed", output }
		: { run, status: "failed", failures: judgement.failures, output };
}

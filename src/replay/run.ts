import * as z from "zod";
import { Id } from "../contracts/common.js";
import { formatIssueList } from "../contracts/index.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { WorkflowRuntime } from "../engine/research-review.js";
import {
	manualNotes,
	parseReplayCase,
	type ReplayCase,
	zodIssues,
} from "./case.js";
import { checkReplayData, type ReplayData } from "./check.js";
import { judgeRun } from "./judge.js";
import { bulletList } from "./problems.js";
import { replayRequest } from "./request.js";

/**
 * - `passed`：全部程式判定的預期結果都達成。
 * - `failed`：格式合格，但有預期結果沒達成，見 failures。
 * - `invalid-format`：agent 的輸出不符契約，不判定，原因在 reason。
 * - `agent-failed`：agent 呼叫丟出例外或被中止。
 */
export type RunStatus = "passed" | "failed" | "invalid-format" | "agent-failed";

export interface RunReport {
	run: number;
	status: RunStatus;
	failures: string[];
	reason?: string;
	/** agent 的原始輸出，manual 預期結果要靠它判斷。 */
	output: unknown;
}

export interface CaseReport {
	caseId: string;
	title: string;
	stage: ReplayCase["stage"];
	runs: number;
	passes: number;
	/** 程式不判定、要人看原始輸出的備註。 */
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
		const issues = zodIssues(parsedArgs.error).map((issue) => ({
			...issue,
			path: `args.${issue.path}`,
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
	const unknown = selected.filter((id) => !known.includes(id));
	if (unknown.length > 0) {
		throw new Error(
			`不認得的案例 id：${unknown.join("、")}；可用的案例：${known.join("、")}`,
		);
	}
	const runs = parsedArgs.data.runs ?? 1;
	const cases = selected.map((id) => {
		const parsed = parseReplayCase(data.cases[id]);
		if (!parsed.ok) throw new Error(`案例「${id}」不合格`);
		return parsed.value;
	});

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
		(_, index): RunReport =>
			reports[index] ?? {
				run: tasks[index]?.run ?? 0,
				status: "agent-failed",
				failures: [],
				reason: "這一次被中止",
				output: null,
			},
	);

	const reported = cases.map((replayCase): CaseReport => {
		const own = tasks.flatMap(({ replayCase: c }, index) =>
			c === replayCase && results[index] ? [results[index]] : [],
		);
		const passes = own.filter((result) => result.status === "passed").length;
		runtime.log(`${replayCase.id}：${passes}/${own.length} 次通過`);
		return {
			caseId: replayCase.id,
			title: replayCase.title,
			stage: replayCase.stage,
			runs: own.length,
			passes,
			manual: manualNotes(replayCase.expectations),
			results: own,
		};
	});
	return { cases: reported, agents: tasks.length };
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
			failures: [],
			reason: error instanceof Error ? error.message : String(error),
			output: null,
		};
	}
	const judgement = judgeRun(replayCase, pack, output);
	if (judgement.status === "invalid-format") {
		return {
			run,
			status: "invalid-format",
			failures: [],
			reason: judgement.reason,
			output,
		};
	}
	return {
		run,
		status: judgement.failures.length === 0 ? "passed" : "failed",
		failures: judgement.failures,
		output,
	};
}

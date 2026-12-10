import type { WorkflowGlobals } from "../workflow/entry.js";
import type { ReplayData } from "./check.js";
import { type ReplayResult, runReplay } from "./run.js";

export async function main(
	globals: WorkflowGlobals,
	args: unknown,
	data: ReplayData,
): Promise<ReplayResult> {
	const { agent, parallel, log } = globals;
	return runReplay(
		{
			agent,
			parallel: <T>(thunks: (() => Promise<T>)[]) =>
				parallel(thunks) as Promise<(T | null)[]>,
			log,
		},
		data,
		args,
	);
}

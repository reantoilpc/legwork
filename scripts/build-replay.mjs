import {
	replayWorkflowFile,
	writeReplayWorkflow,
} from "../src/replay/build.ts";

await writeReplayWorkflow();
console.log(`已產生 ${replayWorkflowFile}`);

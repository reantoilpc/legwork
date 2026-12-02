import { workflowFile, writeWorkflow } from "../src/workflow/build.ts";

await writeWorkflow();
console.log(`已產生 ${workflowFile}`);

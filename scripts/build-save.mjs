import { saveScriptFile, writeSaveScript } from "../src/save/build.ts";

await writeSaveScript();
console.log(`已產生 ${saveScriptFile}`);

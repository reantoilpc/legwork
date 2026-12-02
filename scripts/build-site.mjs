import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [itineraryFile, outDir] = process.argv.slice(2);

if (!itineraryFile || !outDir) {
	console.error("用法：npm run build:site -- <行程資料.json> <輸出目錄>");
	process.exit(2);
}

// Node 的型別剝除不會把 src 裡的 `./x.js` 對應到 `./x.ts`，所以先用 esbuild 在記憶體中打包再載入
const bundled = await build({
	entryPoints: [
		fileURLToPath(new URL("../src/site/build.ts", import.meta.url)),
	],
	bundle: true,
	write: false,
	format: "esm",
	platform: "node",
	target: "node22",
	logLevel: "error",
});
const [output] = bundled.outputFiles;
const { buildSite } = await import(
	`data:text/javascript;base64,${Buffer.from(output.text).toString("base64")}`
);

try {
	for (const file of await buildSite(itineraryFile, outDir)) {
		console.log(`已產生 ${file}`);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}

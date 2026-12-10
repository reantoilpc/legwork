import { createContext, runInContext } from "node:vm";
import type { AgentOptions } from "../engine/research-review.js";

export interface HarnessRuntime {
	agent(prompt: string, options: AgentOptions): Promise<unknown>;
	log?(message: string): void;
}

/**
 * 模擬 Workflow 執行環境：沒有 Node API（實測確認沒有 URL、structuredClone、TextEncoder），
 * 不能由字串產生程式碼（eval、new Function），讀時鐘與亂數會丟例外。
 * 用獨立的 vm context 執行，限制才不會波及測試框架本身。
 */
export async function runWorkflowSource(
	source: string,
	runtime: HarnessRuntime,
	args: unknown,
): Promise<unknown> {
	const context = createContext({}, { codeGeneration: { strings: false } });
	runInContext(
		`
		Date.now = () => { throw new Error("Date.now 在 Workflow 中不可用"); };
		Math.random = () => { throw new Error("Math.random 在 Workflow 中不可用"); };
		const RealDate = Date;
		globalThis.Date = new Proxy(RealDate, {
			construct(target, params) {
				if (params.length === 0) throw new Error("new Date() 在 Workflow 中不可用");
				return Reflect.construct(target, params);
			},
			apply() {
				throw new Error("Date() 在 Workflow 中不可用");
			},
		});
		`,
		context,
	);
	// 開頭的 export 關鍵字；包進函式主體時不能有 export
	const body = source.replace(/^export /, "");
	// 由 vm 編譯而不是在 context 內用 AsyncFunction 建立，才能同時禁止腳本自己由字串產生程式碼
	const script = runInContext(
		`(async function (agent, parallel, pipeline, phase, log, args) {\n${body}\n})`,
		context,
	) as (...values: unknown[]) => Promise<unknown>;
	const parallel = (thunks: (() => Promise<unknown>)[]) =>
		Promise.all(thunks.map((thunk) => thunk().catch(() => null)));
	const unavailable = () => {
		throw new Error("引擎不應使用 pipeline");
	};
	return script(
		runtime.agent,
		parallel,
		unavailable,
		() => {},
		runtime.log ?? (() => {}),
		args,
	);
}

/** Workflow 腳本不能含的寫法；產物檢查要求每一條都不出現。 */
export const forbiddenConstructs: [name: string, pattern: RegExp][] = [
	// 行首的 import 敘述
	["import 敘述", /^\s*import\s/m],
	// 動態 import(...)
	["動態 import", /\bimport\s*\(/],
	// require(...) 呼叫
	["require", /\brequire\s*\(/],
	// Date.now 的引用
	["Date.now", /\bDate\.now\b/],
	// Math.random 的引用
	["Math.random", /\bMath\.random\b/],
	// 不帶參數的 new Date() 或省略括號的 new Date
	["無參數的 new Date", /\bnew Date\s*(\(\s*\)|[^\s(])/],
];

/** 把產物開頭的 meta 字面轉成 JSON 解析；有變數、呼叫或樣板字串時 JSON 解析會失敗。 */
export function parseMeta(source: string): {
	name: string;
	phases: { title: string }[];
} {
	const literal = source.slice(
		"export const meta = ".length,
		source.indexOf("\n};\n") + 2,
	);
	const json = literal
		// 行首未加引號的屬性名稱
		.replace(/^(\s*)([A-Za-z_$][\w$]*):/gm, '$1"$2":')
		// 同一行內接在 { 或 , 後面、未加引號的屬性名稱
		.replace(/([{,]\s*)([A-Za-z_$][\w$]*):/g, '$1"$2":')
		// 物件或陣列結尾前多餘的逗號
		.replace(/,(\s*[}\]])/g, "$1");
	return JSON.parse(json);
}

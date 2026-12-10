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

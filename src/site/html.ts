/** 已跳脫、可直接放進 HTML 的片段；只能由 `html` 產生。 */
export class SafeHtml {
	readonly #value: string;

	constructor(value: string) {
		this.#value = value;
	}

	toString(): string {
		return this.#value;
	}
}

type Interpolation =
	| SafeHtml
	| string
	| number
	| undefined
	| false
	| readonly Interpolation[];

/**
 * 組 HTML 的樣板標籤：插入的字串一律跳脫，SafeHtml 與其陣列原樣放入，
 * undefined 與 false 不輸出，方便寫「有才顯示」的欄位。
 */
export function html(
	strings: TemplateStringsArray,
	...values: Interpolation[]
): SafeHtml {
	let result = strings[0] ?? "";
	values.forEach((value, index) => {
		result += toHtml(value) + (strings[index + 1] ?? "");
	});
	return new SafeHtml(result);
}

function toHtml(value: Interpolation): string {
	if (value === undefined || value === false) return "";
	if (value instanceof SafeHtml) return value.toString();
	if (Array.isArray(value)) return value.map(toHtml).join("");
	return escapeHtml(String(value));
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

import * as z from "zod";

// 小寫英數與連字號組成的 slug，例如 kid-nap、restaurants
export const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

// ISO 4217 三碼幣別，例如 JPY、TWD
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);

export const NonEmptyText = z.string().trim().min(1);

export const Amount = z.strictObject({
	amount: z.number().nonnegative(),
	currency: CurrencyCode,
});

// 含時區的 ISO 8601 時間，例如 2026-11-30T10:15:00+08:00
export const Timestamp = z.iso.datetime({ offset: true });

// 研究員在 schema 驗證失敗時只看得到欄位說明，看不到 zod 的錯誤訊息，所以兩處用同一段話
const WEB_LINK_RULE =
	"小寫 http 或 https 開頭的完整網址；路徑中的非 ASCII 標點（如全形標點、〜、–）與結尾的 .,;:!? 要百分比編碼，網址後的文字與標點要分開";

// 連結要能被家人直接點開查證。不用 z.url()：它靠 URL 物件解析，Workflow 執行環境沒有 URL（#13 實測）。
// 只用 u 旗標：轉成 JSON Schema 的 pattern 時旗標會遺失，而 Workflow 驗證器固定以 unicode 模式編譯（#13 探針）
// 小寫 http(s) 協定、至少兩段的網域名稱（每段字母數字開頭結尾，中間可有連字號；IPv4 也以此形式通過，不檢查數值範圍）或 [IPv6]、選填的 0–65535 埠號、
// 選填的單一 / 或「以 / ? # 開頭、至少再接一個字元、不含空白、結尾不是 .,;:!?」的路徑，且全文沒有非 ASCII 的標點（中點 ・･· 除外）
export const WebLink = z
	.string()
	.regex(
		/^(?!.*(?![\p{ASCII}・･·])\p{P})https?:\/\/(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+|\[[0-9a-fA-F:.]+\])(?::(?:6553[0-5]|655[0-2]\d|65[0-4]\d{2}|6[0-4]\d{3}|[1-5]\d{4}|\d{1,4}))?(?:\/|[/?#]\S*[^\s.,;:!?])?$/u,
		{ message: WEB_LINK_RULE },
	)
	.describe(WEB_LINK_RULE);

export const Source = z.strictObject({
	url: WebLink,
	retrievedAt: Timestamp,
});

/** 擁有者在需求清單提供的資訊（例如旅遊保險理賠電話），id 對應需求編號。 */
export const RequirementSource = z
	.strictObject({ requirementId: Id })
	.describe("擁有者在需求清單提供的資訊才用這種來源，填需求編號，不需要網址");

export function requireSourceWhenVerified(
	info: { status: string; sources: readonly unknown[] },
	ctx: z.RefinementCtx,
): void {
	if (info.status === "verified" && info.sources.length === 0) {
		ctx.addIssue({
			code: "custom",
			message: "已查證的資訊至少要附一個來源，否則請標為推論",
			path: ["sources"],
		});
	}
}

export type IssuePath = readonly (string | number)[];

export const duplicateMessage =
	(label: string) =>
	(value: string): string =>
		`${label}「${value}」重複`;

/** 對重複出現的值各回報一次，路徑指向後出現的那一筆。 */
export function reportRepeatedValues(
	entries: readonly { value: string; path: IssuePath }[],
	ctx: z.RefinementCtx,
	message: (value: string) => string,
): void {
	const seen = new Set<string>();
	for (const { value, path } of entries) {
		if (seen.has(value)) {
			ctx.addIssue({
				code: "custom",
				message: message(value),
				path: [...path],
			});
		}
		seen.add(value);
	}
}

export function reportDuplicates<K extends string>(
	items: readonly Record<K, string>[],
	key: K,
	ctx: z.RefinementCtx,
	pathPrefix: IssuePath,
): void {
	reportRepeatedValues(
		items.map((item, index) => ({
			value: item[key],
			path: [...pathPrefix, index, key],
		})),
		ctx,
		duplicateMessage(key),
	);
}

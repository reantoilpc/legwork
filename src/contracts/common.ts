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

// 連結要能被家人直接點開查證。不用 z.url()：它靠 URL 物件解析，Workflow 執行環境沒有 URL（#13 實測）
// http 或 https 開頭、主機名稱不含空白與 / ? # @，其後的路徑、查詢與錨點都不含空白
export const WebLink = z
	.string()
	.regex(/^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/, {
		message: "要是 http 或 https 開頭的完整網址",
	});

export const Source = z.strictObject({
	url: WebLink,
	retrievedAt: Timestamp,
});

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

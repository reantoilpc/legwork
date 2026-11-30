import { z } from "zod";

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

export const Source = z.strictObject({
	// 只接受 http 與 https，來源要能被家人點開查證
	url: z.url({ protocol: /^https?$/ }),
	retrievedAt: Timestamp,
});

/** 標為已查證卻沒有來源時回報在 sources 欄位。 */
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

/** 對陣列中重複的鍵值各回報一次，路徑指向後出現的那一筆。 */
export function reportDuplicates<K extends string>(
	items: readonly Record<K, string>[],
	key: K,
	ctx: z.RefinementCtx,
	pathPrefix: readonly (string | number)[],
): void {
	const seen = new Set<string>();
	items.forEach((item, index) => {
		const value = item[key];
		if (seen.has(value)) {
			ctx.addIssue({
				code: "custom",
				message: `${key}「${value}」重複`,
				path: [...pathPrefix, index, key],
			});
		}
		seen.add(value);
	});
}

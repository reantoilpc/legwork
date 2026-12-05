import type { PackDefinition } from "../contracts/pack.js";

export type ResearchItem = PackDefinition["items"][number];

export function findItem(
	pack: PackDefinition,
	itemId: string,
): ResearchItem | undefined {
	return pack.items.find(({ id }) => id === itemId);
}

/** 給依賴相關訊息用的項目名稱，例如「景點」、「交通」；套件查不到的 id 照原樣顯示。 */
export function titleList(pack: PackDefinition, itemIds: string[]): string {
	return itemIds
		.map((itemId) => `「${findItem(pack, itemId)?.title ?? itemId}」`)
		.join("、");
}

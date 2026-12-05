import type { PackDefinition } from "../contracts/pack.js";
import {
	freshTarget,
	type PassedItem,
	type ResearchTarget,
} from "./research-review.js";

/** 每個項目（遞移）依賴的項目；套件契約已保證沒有循環。 */
function transitiveDependencies(
	pack: PackDefinition,
	itemId: string,
	seen = new Set<string>(),
): Set<string> {
	const item = pack.items.find(({ id }) => id === itemId);
	for (const dependency of item?.dependsOn ?? []) {
		if (seen.has(dependency)) continue;
		seen.add(dependency);
		transitiveDependencies(pack, dependency, seen);
	}
	return seen;
}

/**
 * 重新研究的項目，連同（遞移）依賴它們的項目一起重查，因為被依賴者是照舊結果研究的。
 * 被連帶的項目沿用上次結果當參考，沒有上次結果就從頭研究；回傳順序依套件項目順序。
 */
export function withDependents(
	pack: PackDefinition,
	targets: ResearchTarget[],
	previousItems: PassedItem[],
): ResearchTarget[] {
	const byId = new Map(targets.map((target) => [target.item.id, target]));
	const titles = new Map(pack.items.map(({ id, title }) => [id, title]));
	return pack.items.flatMap(({ id }): ResearchTarget[] => {
		const upstream = [...transitiveDependencies(pack, id)].filter(
			(dependency) => byId.has(dependency),
		);
		const own = byId.get(id);
		if (upstream.length === 0) return own ? [own] : [];
		const item = pack.items.find((candidate) => candidate.id === id);
		const previous = previousItems.find(({ itemId }) => itemId === id);
		if (!item) return [];
		const base =
			own ??
			(previous
				? { item, problems: [], prior: previous.research }
				: freshTarget(item));
		if (!base.prior) return [base];
		const names = upstream.map((dependency) => `「${titles.get(dependency)}」`);
		return [
			{
				...base,
				problems: [
					...base.problems,
					`依賴的項目${names.join("、")}重新研究了，請依它的新研究結果重新確認`,
				],
			},
		];
	});
}

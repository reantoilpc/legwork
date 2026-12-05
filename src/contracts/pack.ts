import * as z from "zod";
import {
	duplicateMessage,
	Id,
	NonEmptyText,
	reportDuplicates,
	reportRepeatedValues,
} from "./common.js";

const IntakeQuestion = z.strictObject({
	id: Id,
	text: NonEmptyText,
});

const ResearchItem = z.strictObject({
	id: Id,
	title: NonEmptyText,
	researchBrief: NonEmptyText,
	rubric: NonEmptyText,
	// 依賴的項目通過審核後才研究這個項目，並拿到它們的研究結果
	dependsOn: z.array(Id).optional(),
});

export const PackDefinition = z
	.strictObject({
		id: Id,
		title: NonEmptyText,
		intakeQuestions: z.array(IntakeQuestion),
		items: z.array(ResearchItem).min(1),
		integratorRubric: NonEmptyText,
		// 第一版只有旅行套件，統整結果一律是行程資料
		outputFormat: z.enum(["itinerary"]),
		lessons: z.string().optional(),
	})
	.superRefine((pack, ctx) => {
		reportDuplicates(pack.intakeQuestions, "id", ctx, ["intakeQuestions"]);
		reportDuplicates(pack.items, "id", ctx, ["items"]);
		reportDependencyProblems(pack.items, ctx);
	});

function reportDependencyProblems(
	items: readonly { id: string; dependsOn?: string[] | undefined }[],
	ctx: z.RefinementCtx,
): void {
	const ids = new Set(items.map((item) => item.id));
	items.forEach((item, index) => {
		const path = ["items", index, "dependsOn"];
		(item.dependsOn ?? []).forEach((dependency, d) => {
			if (!ids.has(dependency)) {
				ctx.addIssue({
					code: "custom",
					message: `依賴的研究項目「${dependency}」不存在`,
					path: [...path, d],
				});
			} else if (dependency === item.id) {
				ctx.addIssue({
					code: "custom",
					message: `研究項目「${item.id}」不能依賴自己`,
					path: [...path, d],
				});
			}
		});
		reportRepeatedValues(
			(item.dependsOn ?? []).map((value, d) => ({
				value,
				path: [...path, d],
			})),
			ctx,
			duplicateMessage("依賴項目"),
		);
	});
	reportCycle(items, ctx);
}

/** 自我依賴與不存在的依賴已另外回報，這裡只看其餘依賴能否排出順序；每份套件只回報一次。 */
function reportCycle(
	items: readonly { id: string; dependsOn?: string[] | undefined }[],
	ctx: z.RefinementCtx,
): void {
	const ids = new Set(items.map((item) => item.id));
	const edges = items.map((item) =>
		(item.dependsOn ?? []).filter((d) => ids.has(d) && d !== item.id),
	);
	const remaining = new Set(items.map((item) => item.id));
	// 反覆剔除沒有依賴、或沒人依賴的項目，剩下的都在環上
	for (let changed = true; changed; ) {
		changed = false;
		items.forEach((item, index) => {
			if (!remaining.has(item.id)) return;
			const dependsOnRemaining = edges[index]?.some((d) => remaining.has(d));
			const dependedOn = items.some(
				(other, o) =>
					remaining.has(other.id) && edges[o]?.includes(item.id),
			);
			if (!dependsOnRemaining || !dependedOn) {
				remaining.delete(item.id);
				changed = true;
			}
		});
	}
	const index = items.findIndex((item) => remaining.has(item.id));
	if (index < 0) return;
	const target = (items[index]?.dependsOn ?? []).findIndex((d) =>
		remaining.has(d),
	);
	ctx.addIssue({
		code: "custom",
		message: `研究項目「${items[index]?.id}」的依賴形成循環`,
		path: ["items", index, "dependsOn", target],
	});
}

export type PackDefinition = z.infer<typeof PackDefinition>;

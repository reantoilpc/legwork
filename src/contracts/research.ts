import * as z from "zod";
import {
	NonEmptyText,
	RequirementSource,
	requireSourceWhenVerified,
	Source,
} from "./common.js";

const ResearchEntry = z
	.strictObject({
		name: NonEmptyText,
		nameLocal: NonEmptyText.optional(),
		detail: NonEmptyText,
		// 研究員只區分查得到與推論的；「待確認」由複查流程在行程資料上標記
		status: z.enum(["verified", "inferred"]),
		sources: z.array(z.union([Source, RequirementSource])),
	})
	.superRefine(requireSourceWhenVerified);

export const ResearchResult = z.strictObject({
	summary: NonEmptyText,
	entries: z.array(ResearchEntry),
});

export type ResearchResult = z.infer<typeof ResearchResult>;

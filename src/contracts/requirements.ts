import * as z from "zod";
import {
	Amount,
	duplicateMessage,
	Id,
	NonEmptyText,
	reportDuplicates,
	reportRepeatedValues,
} from "./common.js";

const ALL_ITEMS = "*";

export const ResearchItemRef = z.union([z.literal(ALL_ITEMS), Id]);

const Requirement = z.strictObject({
	id: Id,
	text: NonEmptyText,
	appliesTo: z
		.array(ResearchItemRef)
		.min(1)
		.refine((ids) => !ids.includes(ALL_ITEMS) || ids.length === 1, {
			message: `「${ALL_ITEMS}」代表全部研究項目，不能和其他項目並列`,
		})
		.superRefine((ids, ctx) => {
			reportRepeatedValues(
				ids.map((id, index) => ({ value: id, path: [index] })),
				ctx,
				duplicateMessage("研究項目"),
			);
		}),
});

export const RequirementList = z
	.strictObject({
		requirements: z.array(Requirement).min(1),
		budget: Amount.extend({ covers: NonEmptyText }),
	})
	.superRefine((list, ctx) => {
		reportDuplicates(list.requirements, "id", ctx, ["requirements"]);
	});

export type RequirementList = z.infer<typeof RequirementList>;
export type Requirement = RequirementList["requirements"][number];

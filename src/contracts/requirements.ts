import { z } from "zod";
import { Amount, Id, NonEmptyText, reportDuplicates } from "./common.js";

export const ALL_ITEMS = "*";

const Requirement = z.strictObject({
	id: Id,
	text: NonEmptyText,
	appliesTo: z
		.array(z.union([z.literal(ALL_ITEMS), Id]))
		.min(1)
		.refine((ids) => !ids.includes(ALL_ITEMS) || ids.length === 1, {
			message: `「${ALL_ITEMS}」代表全部研究項目，不能和其他項目並列`,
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

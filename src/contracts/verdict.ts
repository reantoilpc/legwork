import { z } from "zod";
import { Id, NonEmptyText, reportDuplicates } from "./common.js";

const RequirementCheck = z.strictObject({
	requirementId: Id,
	met: z.boolean(),
	evidence: NonEmptyText,
});

export const ReviewVerdict = z
	.strictObject({
		pass: z.boolean(),
		checks: z.array(RequirementCheck),
		/** 能靠再研究解決的問題。 */
		fixes: z.array(NonEmptyText),
		/** 只有擁有者能決定的事。 */
		questionsForOwner: z.array(NonEmptyText),
	})
	.superRefine((verdict, ctx) => {
		reportDuplicates(verdict.checks, "requirementId", ctx, ["checks"]);
		if (verdict.pass && verdict.checks.some((check) => !check.met)) {
			ctx.addIssue({
				code: "custom",
				message: "有需求沒有達成，不能判定通過",
				path: ["pass"],
			});
		}
	});

export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

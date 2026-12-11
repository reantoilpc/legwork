import * as z from "zod";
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
		/** 只有擁有者能決定、而且答案會推翻安排的事；有這種問題時項目要停下來問。 */
		questionsForOwner: z.array(NonEmptyText),
		/** 先照假設排、事後再向擁有者確認也行得通的事；不妨礙通過。 */
		assumptions: z.array(NonEmptyText),
		/** 官方本來就沒公告、重查也查不到的資訊；不妨礙通過，會轉成待確認的假設。 */
		unobtainable: z.array(
			z.strictObject({
				text: NonEmptyText,
				/** 用來分辨「沒查」與「真的查不到」。 */
				triedSources: z.array(NonEmptyText).min(1),
			}),
		),
		/** 不影響行程可行性、補上會更好的細節；不妨礙通過，會轉成行前待辦。 */
		suggestions: z.array(NonEmptyText),
		/** 重審（提示詞帶有「當時退回的問題」）時填：依該清單的順序，每個問題一筆，回報這輪修好了沒；第一輪審核不填。`problem` 抄自該清單，供對照與日後稽核規劃結果；引擎只用順序、條數與 `fixed`。 */
		previousProblemsFixed: z
			.array(z.strictObject({ problem: NonEmptyText, fixed: z.boolean() }))
			.optional(),
	})
	.superRefine((verdict, ctx) => {
		reportDuplicates(verdict.checks, "requirementId", ctx, ["checks"]);
		if (!verdict.pass) return;
		if (verdict.checks.length === 0) {
			ctx.addIssue({
				code: "custom",
				message: "沒有逐條檢查任何需求，不能判定通過",
				path: ["checks"],
			});
		}
		if (verdict.checks.some((check) => !check.met)) {
			ctx.addIssue({
				code: "custom",
				message: "有需求沒有達成，不能判定通過",
				path: ["pass"],
			});
		}
		if (verdict.fixes.length > 0) {
			ctx.addIssue({
				code: "custom",
				message: "還有要再研究修正的問題，不能判定通過",
				path: ["fixes"],
			});
		}
		if (verdict.questionsForOwner.length > 0) {
			ctx.addIssue({
				code: "custom",
				message: "還有要問擁有者的問題，不能判定通過",
				path: ["questionsForOwner"],
			});
		}
	});

export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

import * as z from "zod";
import { Id, NonEmptyText } from "./common.js";

/** 編號加文字：行程中的假設，以及審核員的補充建議都是這個形狀。 */
export const Assumption = z.strictObject({ id: Id, text: NonEmptyText });
export type Assumption = z.infer<typeof Assumption>;

/** 審核員先照假設通過、待擁有者確認的事；unobtainable 表示來自官方查不到的資訊。 */
export const ReviewAssumption = Assumption.extend({
	unobtainable: z.boolean(),
});
export type ReviewAssumption = z.infer<typeof ReviewAssumption>;

/** 規劃結果彙整給擁有者確認的假設。 */
export const PlanAssumption = ReviewAssumption.extend({
	/** 擁有者修正這條假設時要重跑的研究項目，依 pack 項目順序。 */
	affects: z.array(Id),
});
export type PlanAssumption = z.infer<typeof PlanAssumption>;

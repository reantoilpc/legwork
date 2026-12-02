import * as z from "zod";
import { Id, NonEmptyText } from "./common.js";

/** 審核員先照假設通過、待擁有者確認的事。 */
export const Assumption = z.strictObject({ id: Id, text: NonEmptyText });
export type Assumption = z.infer<typeof Assumption>;

/** 規劃結果彙整給擁有者確認的假設。 */
export const PlanAssumption = Assumption.extend({
	/** 擁有者修正這條假設時要重跑的研究項目，依 pack 項目順序。 */
	affects: z.array(Id),
});
export type PlanAssumption = z.infer<typeof PlanAssumption>;

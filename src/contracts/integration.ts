import * as z from "zod";
import { Id, NonEmptyText } from "./common.js";
import { Itinerary } from "./itinerary.js";
import { ResearchItemRef } from "./requirements.js";

/** 審核員二號的統整結果。 */
export const IntegrationResult = z.strictObject({
	itinerary: Itinerary,
	coveredRequirementIds: z.array(Id),
	/** 研究內容不足以解決的缺漏；itemId 為「*」表示無法歸屬單一研究項目。 */
	gaps: z.array(
		z.strictObject({
			itemId: ResearchItemRef,
			/** 適用全部項目的需求沒被涵蓋時，統整員用它指定由 itemId 這個項目負責重查。 */
			requirementId: Id.optional(),
			problem: NonEmptyText,
		}),
	),
	/** 行程中每條假設合併自哪些審核假設編號（`${itemId}-a${n}`）。 */
	assumptionSources: z.array(
		z.strictObject({ assumptionId: Id, from: z.array(Id) }),
	),
});

export type IntegrationResult = z.infer<typeof IntegrationResult>;

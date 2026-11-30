import { z } from "zod";
import { Id, NonEmptyText } from "./common.js";
import { Itinerary } from "./itinerary.js";
import { ALL_ITEMS } from "./requirements.js";

/** 審核員二號的統整結果。 */
export const IntegrationResult = z.strictObject({
	itinerary: Itinerary,
	coveredRequirementIds: z.array(Id),
	/** 研究內容不足以解決的缺漏；itemId 為「*」表示無法歸屬單一研究項目。 */
	gaps: z.array(
		z.strictObject({
			itemId: z.union([z.literal(ALL_ITEMS), Id]),
			problem: NonEmptyText,
		}),
	),
});

export type IntegrationResult = z.infer<typeof IntegrationResult>;

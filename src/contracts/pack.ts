import * as z from "zod";
import { Id, NonEmptyText, reportDuplicates } from "./common.js";

const IntakeQuestion = z.strictObject({
	id: Id,
	text: NonEmptyText,
});

const ResearchItem = z.strictObject({
	id: Id,
	title: NonEmptyText,
	researchBrief: NonEmptyText,
	rubric: NonEmptyText,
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
	});

export type PackDefinition = z.infer<typeof PackDefinition>;

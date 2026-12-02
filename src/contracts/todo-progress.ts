import * as z from "zod";
import { Id, reportDuplicates, Timestamp } from "./common.js";

/**
 * 行前待辦的勾選狀態，與行程資料分開存放並以待辦 id 對應。
 * 第一版只存在各自的手機；日後全家同步時，以 updatedAt 較新者為準合併。
 * 對不到現有待辦的 todoId（待辦在重新統整後被移除）不算錯誤，由使用端忽略。
 */
export const TodoProgress = z
	.strictObject({
		formatVersion: z.literal(0),
		checks: z.array(
			z.strictObject({
				todoId: Id,
				done: z.boolean(),
				updatedAt: Timestamp,
			}),
		),
	})
	.superRefine((progress, ctx) => {
		reportDuplicates(progress.checks, "todoId", ctx, ["checks"]);
	});

export type TodoProgress = z.infer<typeof TodoProgress>;

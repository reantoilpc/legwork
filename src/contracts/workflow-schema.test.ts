import { describe, expect, it } from "vitest";
import { contractKinds, toWorkflowSchema } from "./index.js";

type JsonNode = Record<string, unknown>;

function isJsonNode(value: unknown): value is JsonNode {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 走訪 schema 中所有物件節點，回傳 required 不在 properties 裡的欄位。 */
function requiredOutsideProperties(node: unknown, path = "#"): string[] {
	if (Array.isArray(node)) {
		return node.flatMap((child, i) =>
			requiredOutsideProperties(child, `${path}/${i}`),
		);
	}
	if (!isJsonNode(node)) return [];
	const properties = isJsonNode(node.properties) ? node.properties : {};
	const required: unknown[] = Array.isArray(node.required) ? node.required : [];
	const own = required
		.filter((key) => !Object.hasOwn(properties, String(key)))
		.map((key) => `${path}: ${String(key)}`);
	return [
		...own,
		...Object.entries(node).flatMap(([key, child]) =>
			requiredOutsideProperties(child, `${path}/${key}`),
		),
	];
}

describe.each(contractKinds)("toWorkflowSchema(%s)", (kind) => {
	const schema = toWorkflowSchema(kind);

	it("根節點是帶 properties 的 object", () => {
		expect(schema.type).toBe("object");
		expect(isJsonNode(schema.properties)).toBe(true);
	});

	it("每一層的 required 都是 properties 的子集", () => {
		expect(requiredOutsideProperties(schema)).toEqual([]);
	});

	// 實測（#13）：Workflow 的驗證器不認得 2020-12 的 $schema，agent 在派出前就被拒絕
	it("不帶 $schema 宣告", () => {
		expect(JSON.stringify(schema)).not.toContain('"$schema"');
	});

	it("是純 JSON，可以直接序列化後交給 Workflow", () => {
		expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
	});
});

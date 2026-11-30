import { describe, expect, it } from "vitest";
import { packageLabel } from "./package-info.js";

describe("packageLabel", () => {
	it("以 名稱@版本 的形式回報目前套件", () => {
		expect(packageLabel()).toBe("legwork@0.1.0");
	});
});

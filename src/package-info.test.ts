import { describe, expect, it } from "vitest";
import { packageLabel } from "./package-info.js";

describe("packageLabel", () => {
	it("以 名稱@版本 的形式回報目前套件", () => {
		// 符合 legwork@主版.次版.修訂；不寫死版本，升版時不必改測試
		expect(packageLabel()).toMatch(/^legwork@\d+\.\d+\.\d+$/);
	});
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validate } from "../contracts/index.js";

// 引擎 skill 讀這份檔案原樣當作 Workflow 的 args.pack，格式錯了要到實跑才會發現
const packFile = join(
	import.meta.dirname,
	"../../.claude/skills/legwork/packs/travel.json",
);

describe("引擎 skill 內附的旅行最小套件", () => {
	const result = validate("pack", JSON.parse(readFileSync(packFile, "utf8")));

	it("符合套件契約", () => {
		expect(result.ok ? [] : result.issues).toEqual([]);
	});

	it("最小版只有「景點與時段」一個研究項目", () => {
		if (!result.ok) throw new Error("套件應該通過驗證");
		expect(result.value.items.map((item) => item.id)).toEqual(["sights"]);
	});
});

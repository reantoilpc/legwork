import { describe, expect, it } from "vitest";
import * as z from "zod";
import { WebLink } from "./common.js";

// Workflow 驗證器只拿到 JSON Schema 的 pattern，並以 unicode 模式編譯（#13 探針）
const { pattern } = z.toJSONSchema(WebLink, { target: "draft-07" }) as {
	pattern: string;
};
const workflowPattern = new RegExp(pattern, "u");

describe("WebLink", () => {
	it.each([
		"https://www.kahaku.go.jp/english/riyou/nyukan-annai/",
		"http://example.com",
		"https://example.com:8080/a/b?lang=ja&x=1#top",
		"https://例え.jp/パス",
		"https://[2001:DB8::1]/",
		"https://example.com/",
		"https://[::1]:8080/",
		"https://example.com/@user",
		"https://example.com/wiki/Foo_(bar)",
		"https://files.example.com/a/261017%EF%BC%9Acalender%20202712.pdf",
		"https://example.com:443/search?q=東京&lang=ja#results",
		"https://my-site.example.com:65535/",
		"https://a.io",
		"https://ja.wikipedia.org/wiki/東京ディズニー・リゾート",
		"https://example.jp/ｶﾌｪ･ﾚｽﾄﾗﾝ",
	])("接受 %s", (link) => {
		expect(WebLink.safeParse(link).success).toBe(true);
		expect(workflowPattern.test(link)).toBe(true);
	});

	it.each([
		"某個親子部落格",
		"ftp://example.com/file",
		"javascript:alert(1)",
		"https://",
		"https:///path",
		"https://exa mple.com",
		"https://example.com/有 空白",
		"//example.com",
		"example.com",
		"https://:80",
		"https://...",
		"https://example..com",
		"https://example.com:abc",
		"https://example.com）",
		"https://example.com/path。",
		"https://example.com，見下",
		"https://example.com）/x",
		"https://example.com】",
		"https://example.com/《書名》",
		"https://example.com/……",
		"https://-",
		"https://-example.com",
		"https://example-.com",
		"https://a",
		"https://example.com:99999",
		"https://example.com:65536",
		"HTTPS://example.com",
		"https://example.com/path.",
		"https://example.com/a,",
		"https://example.com/?q=1;",
		"https://example.com/a:",
		"https://example.com/a!",
		"https://example.com/a?",
		"https://example.com?",
		"https://example.com#",
	])("拒絕 %s", (link) => {
		expect(WebLink.safeParse(link).success).toBe(false);
		expect(workflowPattern.test(link)).toBe(false);
	});

	it("schema 帶有寫給研究員的格式說明", () => {
		expect(z.toJSONSchema(WebLink, { target: "draft-07" })).toMatchObject({
			description: expect.stringContaining("百分比編碼"),
		});
	});
});

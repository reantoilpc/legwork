import { describe, expect, it } from "vitest";
import { WebLink } from "./common.js";

describe("WebLink", () => {
	it.each([
		"https://www.kahaku.go.jp/english/riyou/nyukan-annai/",
		"http://example.com",
		"https://example.com:8080/a/b?lang=ja&x=1#top",
		"https://例え.jp/パス",
	])("接受 %s", (link) => {
		expect(WebLink.safeParse(link).success).toBe(true);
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
	])("拒絕 %s", (link) => {
		expect(WebLink.safeParse(link).success).toBe(false);
	});
});

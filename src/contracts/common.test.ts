import { describe, expect, it } from "vitest";
import { WebLink } from "./common.js";

describe("WebLink", () => {
	it.each([
		"https://www.kahaku.go.jp/english/riyou/nyukan-annai/",
		"http://example.com",
		"https://example.com:8080/a/b?lang=ja&x=1#top",
		"https://例え.jp/パス",
		"HTTPS://example.com",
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
	])("拒絕 %s", (link) => {
		expect(WebLink.safeParse(link).success).toBe(false);
	});
});

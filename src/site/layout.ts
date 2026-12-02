import { html, type SafeHtml } from "./html.js";

/** 每一頁共用的 HTML 外框；內容完全由伺服端產生，不需要 JavaScript 就能閱讀。 */
export function layout(page: { title: string; body: SafeHtml }): string {
	return `<!doctype html>\n${html`<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<style>${styles}</style>
</head>
<body>
${page.body}
</body>
</html>
`}`;
}

// 極長的當地地名沒有空白可斷行，要允許任意位置斷行才不會撐破手機畫面
const styles = html`
body { font-family: system-ui, sans-serif; line-height: 1.6; margin: 0 auto; max-width: 40rem; padding: 0 1rem 2rem; overflow-wrap: anywhere; }
ol.timeline { list-style: none; padding: 0; }
ol.timeline > li { border-left: 3px solid #999; margin: 0 0 1rem; padding-left: 0.75rem; }
.time { font-variant-numeric: tabular-nums; font-weight: bold; }
.local, .place { color: #555; }
`;

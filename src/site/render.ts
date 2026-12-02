import type { Itinerary } from "../contracts/itinerary.js";
import { renderOverviewPage } from "./overview-page.js";

export interface SitePage {
	/** 相對於輸出目錄的檔案路徑，例如 `index.html`。 */
	path: string;
	html: string;
}

/** 由一份已通過驗證的行程資料產生整個網站的所有頁面；新增頁面時加在這裡。 */
export function renderSite(itinerary: Itinerary): SitePage[] {
	return [{ path: "index.html", html: renderOverviewPage(itinerary) }];
}

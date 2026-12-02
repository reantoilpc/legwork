# Legwork

Legwork 是一個 Claude Code plugin，提供「問清楚 → 研究 → 審核 → 統整」的通用規劃引擎與可抽換的領域套件（第一個套件是旅行）。整體規格見 issue #1。

## 開發環境需求

- Node.js 22（版本記錄在 `.nvmrc`，使用 nvm 時可執行 `nvm use`）
- npm（隨 Node.js 安裝）

## 安裝相依套件

```bash
npm ci
```

`npm ci` 會依 `package-lock.json` 安裝固定版本；要新增或升級套件時才用 `npm install`，並一併 commit 更新後的 `package-lock.json`。

## 常用指令

| 指令                     | 用途                                          |
| ------------------------ | --------------------------------------------- |
| `npm test`               | 以 Vitest 執行所有測試                        |
| `npm run lint`           | 以 Biome 檢查 lint 與格式                     |
| `npm run format`         | 以 Biome 自動修正格式與可自動修正的 lint 問題 |
| `npm run typecheck`      | 以 TypeScript（strict）做型別檢查             |
| `npm run build:workflow` | 把規劃引擎打包成 Workflow 腳本                |

Biome 不檢查 `.claude/workflows/` 與 `SKILL.md`：Workflow 腳本有頂層 `return`，Biome 無法解析；Biome 的 Markdown formatter 會在 SKILL.md 的 frontmatter 開頭插入空行。改動這些檔案時，請手動維持 tab 縮排與雙引號；`legwork-plan.js` 是打包產生的檔案，不要手動修改（見下方「Workflow 打包產物」）。

## 資料格式

引擎、Workflow 與網站共用的資料格式定義在 `src/contracts/`（以 zod 撰寫）：

| 種類           | 用途                                               |
| -------------- | -------------------------------------------------- |
| `requirements` | 已確認的需求清單與總預算                           |
| `pack`         | 領域套件定義（題庫、研究項目、審核標準、輸出格式） |
| `research`     | 研究員的研究結果                                   |
| `verdict`      | 審核員一號的逐條審核結果                           |
| `integration`  | 審核員二號的統整結果（內含行程資料與缺漏）         |
| `itinerary`    | 行程資料，網站唯一的資料來源                       |
| `todoProgress` | 行前待辦的勾選狀態，與行程資料分開存放             |

- `validate(kind, data)`：驗證資料，回傳 `{ ok, value }` 或 `{ ok: false, issues }`。
- `toWorkflowSchema(kind)`：轉成 Workflow `agent({ schema })` 可用的 JSON Schema。跨欄位規則（id 唯一、已查證須附來源等）無法以 JSON Schema 表達，拿到 agent 輸出後仍要再呼叫 `validate`。
- 範例資料在 `fixtures/contracts/<種類>/valid|invalid/`，供網站與引擎測試共用。不通過的範例以 `{ reason, expectedIssuePath, document }` 包裝，`document` 才是資料本身。

## Workflow 打包產物

規劃引擎打包成具名 Workflow `legwork-plan`，產物是 `.claude/workflows/legwork-plan.js`，以 `Workflow({ name: "legwork-plan", args })` 執行：

- 入口是 `src/workflow/entry.ts`，打包設定在 `src/workflow/build.ts`（esbuild）。
- `args` 要有 `requirements`、`pack`、含時區的 `now`，`limits` 選填；不合格時會列出問題並在派出 agent 前停下。
- 選填 `revise` 用來更正上次結果的假設：`previous` 放上次 ready 結果的 `items` 與 `assumptions`，`corrections` 列出 `{ assumptionId, correction }`；只重跑被更正假設影響的項目，再重新統整。
- ready 結果多了 `assumptions`，每條含 `id`、`text` 與 `affects`（更正時要重跑的研究項目）。
- 改了 `src/` 底下會被打包的程式碼後，要執行 `npm run build:workflow` 並把產物一起 commit。CI 的一致性測試（`src/workflow/bundle.test.ts`）會比對重新打包的結果，忘記重新打包就會失敗。
- 產物不能含 `import`／`require`、`Date.now()`、`Math.random()`、不帶參數的 `new Date()`，同一支測試會檢查，並在模擬的 Workflow 限制下實際執行產物。

## 天氣更新

`src/weather/` 更新行程資料每一天的 `weather` 欄位，資料來源是 Open-Meteo（免 key，限非商業用途）：

- `updateWeather(itinerary, { now, source })`：以目的地時區（`trip.destination.timeZone`）計算今天；今天起 16 天內（含今天）寫入每日預報，之後的日子寫入最近 10 個已有歷史資料年份的同日平均（最高溫、最低溫、降雨量）。今天以前的日子保留原資料。
- 回傳 `status`：`updated`、`trip-ended`（目的地今天已過結束日，原樣回傳）、`no-coordinates`（目的地沒有座標，無法查詢）；`problems` 列出沒能更新的原因，那些日子保留上一次的資料。更新後的資料不符合 itinerary 契約時整份不寫入。
- `createOpenMeteoSource({ fetch, now })`：以 Node 的 `fetch` 呼叫 forecast API 與 historical archive API。自動測試只用假時鐘與假來源，不連網路；每日排程另見 #33。

## 持續整合

`.github/workflows/ci.yml` 會在 pull request 與 push 到 main 時依序執行 lint、型別檢查與測試，結果顯示在 PR 的檢查欄位。

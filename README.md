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
| `npm run build:save`     | 把寫檔腳本打包成單檔（見「寫檔腳本」）        |
| `npm run build:site`     | 由行程資料建置靜態行程網站                    |
| `npm run build:replay`   | 產生回歸案例的 Workflow（見「回歸案例」）     |

Biome 不檢查 `.claude/workflows/`、`.claude/skills/legwork/scripts/`、`.claude/agents/` 與 `SKILL.md`：Workflow 腳本有頂層 `return`，Biome 無法解析；Biome 的 Markdown formatter 會在 SKILL.md 與 agent 定義檔的 frontmatter 開頭插入空行。改動這些檔案時，請手動維持 tab 縮排與雙引號；`legwork-plan.js` 是打包產生的檔案，不要手動修改（見下方「Workflow 打包產物」）；`scripts/save-plan-result.mjs` 也是打包產物，不要手動修改，改了 `src/save` 要執行 `npm run build:save`。

## 資料格式

引擎、Workflow 與網站共用的資料格式定義在 `src/contracts/`（以 zod 撰寫）：

| 種類           | 用途                                                     |
| -------------- | -------------------------------------------------------- |
| `requirements` | 已確認的需求清單與總預算                                 |
| `pack`         | 領域套件定義（題庫、研究項目與依賴、審核標準、輸出格式） |
| `research`     | 研究員的研究結果                                         |
| `verdict`      | 審核員一號的逐條審核結果                                 |
| `integration`  | 審核員二號的統整結果（內含行程資料與缺漏）               |
| `itinerary`    | 行程資料，網站唯一的資料來源                             |
| `todoProgress` | 行前待辦的勾選狀態，與行程資料分開存放                   |

- `validate(kind, data)`：驗證資料，回傳 `{ ok, value }` 或 `{ ok: false, issues }`。
- `toWorkflowSchema(kind)`：轉成 Workflow `agent({ schema })` 可用的 JSON Schema。跨欄位規則（id 唯一、已查證須附來源等）無法以 JSON Schema 表達，拿到 agent 輸出後仍要再呼叫 `validate`。
- 範例資料在 `fixtures/contracts/<種類>/valid|invalid/`，供網站與引擎測試共用。不通過的範例以 `{ reason, expectedIssuePath, document }` 包裝，`document` 才是資料本身。

## Workflow 打包產物

規劃引擎打包成具名 Workflow `legwork-plan`，產物是 `.claude/workflows/legwork-plan.js`，以 `Workflow({ name: "legwork-plan", args })` 執行：

- 入口是 `src/workflow/entry.ts`，打包設定在 `src/workflow/build.ts`（esbuild）。
- `args` 要有 `requirements`、`pack`、含時區的 `now`，`limits` 選填；不合格時會列出問題並在派出 agent 前停下。
- 研究項目可用選填的 `dependsOn` 宣告依賴其他項目（`pack` 契約驗證：依賴不存在、依賴自己、重複、循環都會被拒絕）：
  - 執行順序：沒有依賴的項目同時開始，被依賴的項目通過審核後，依賴它的項目才開始，同一層的項目平行；沒有宣告依賴的套件行為不變。
  - 依賴項目已通過的研究結果會放進被依賴者的研究與審核提示詞；被依賴者只照那些結果實際安排的內容研究（例如交通只查景點實際要走的路線）。
  - 依賴的項目沒通過（卡住）時，被依賴者不派 agent，標為卡住、`stopReason` 為 `dependency-not-passed`、`rounds` 為 0；依賴的項目被 agent 上限中斷時，被依賴者也標為中斷。
  - 依賴項目重新研究時，（遞移）依賴它的項目一律連帶重查：統整退回（`gaps` 或需求沒涵蓋）、`revise` 更正假設、`resume` 接續（需求變更或上次沒通過）都一樣，連帶重查的項目拿上次研究與「依賴的項目重新研究了」說明；`resume` 在判斷過期前就已補上連帶項目，所以它們不看研究時間。反方向不連帶：只重查交通不會重查景點。代價是規劃時間變長、agent 數增加，最終仍受 `maxAgents` 限制。
- 選填 `revise` 用來更正上次結果的假設：`previous` 放上次 ready 結果的 `items` 與 `assumptions`，`corrections` 列出 `{ assumptionId, correction }`；只重跑被更正假設影響的項目，再重新統整。
- 選填 `resume` 用來在擁有者回答卡住的問題後接續上次的規劃，不能與 `revise` 同時使用：
  - `requirements`：上次規劃用的需求清單；`items`：上次結果 `items` 中 `status` 為 `passed` 的項目，原樣傳入。
  - 重跑的項目：上次沒通過的項目（卡住、中斷或結果中沒有的），加上受需求變更影響的已通過項目。需求變更指新增，或同一 `id` 的 `text`、`appliesTo` 改變；`appliesTo` 為 `*` 時影響全部項目。只刪除需求不重跑，統整時仍會對整份需求清單檢查涵蓋。其餘項目沿用上次結果，再照常統整。
  - 過期依每個項目的研究時間判斷：要沿用的項目中只要有一個 `researchedAt` 距今（`now`）超過 14 天，就不沿用任何項目、整份重新規劃，剛好 14 天仍沿用；要重跑的項目不看研究時間。`researchedAt` 晚於 `now` 視為輸入不合格。
  - 結果的 `resume` 說明這次怎麼接續：`{ status: "resumed", rerun }` 列出重跑的項目，`{ status: "expired", stale }` 表示因為過期整份重新規劃，`stale` 列出過期項目的 `itemId` 與 `researchedAt`。
- 通過的項目都帶 `researchedAt`：通過審核那次規劃的 `now`，沿用上次結果（修正假設或接續）時保留原值，所以接續後又卡住、再接續時仍以最初的研究時間判斷過期。`revise` 沒有過期規則，但上次結果的項目同樣要帶 `researchedAt`。
- `revise` 與 `resume` 的上次項目都不能有套件以外或重複的 `itemId`。上次結果沒有套件後來新增的項目時（例如舊結果沒有交通），`revise` 與 `resume` 都把它當新項目從頭研究，不會報錯。
- 卡住時結果的 `items` 也保留已通過項目的完整結果，下次接續直接取用。
- 每一種結果都帶 `requirements`：這次規劃實際用的需求清單（含修正假設時加入的更正需求），存檔後接續規劃的 `resume.requirements` 由它取得。
- 行程的 `budgetSummary` 是整趟估計總花費：`low`、`high`（皆為 `Money`，雙幣別並附匯率日期，下限不得大於上限，兩者幣別要一致）、`includes`（含哪些類別，例如門票、交通、餐費）、`basis`（估算依據）與選填的 `overrunReason`（超支理由）。欄位在契約中可省略，舊行程仍可讀與建置網站；但新統整的結果由引擎要求必填。
- ready 結果多了 `assumptions`，每條含 `id`、`text` 與 `affects`（更正時要重跑的研究項目）。
- 改了 `src/` 底下會被打包的程式碼後，要執行 `npm run build:workflow` 並把產物一起 commit。CI 的一致性測試（`src/workflow/bundle.test.ts`）會比對重新打包的結果，忘記重新打包就會失敗。
- 產物不能含 `import`／`require`、`Date.now()`、`Math.random()`、不帶參數的 `new Date()`，同一支測試會檢查，並在模擬的 Workflow 限制下實際執行產物。

## 回歸案例

改了審核或統整的提示詞、審核標準後，用 `evals/replay/cases/` 的固定輸入重放過去實跑發現的失敗，由程式判定有沒有再犯：先 `npm run build:replay`，再請 Claude 執行 Workflow `legwork-replay`。重放會派出真的 agent（審核案例約 US$1–2 一次），超過 1 個 agent 要先取得擁有者同意。案例格式、執行方式與怎麼從新的失敗加案例見 [`evals/replay/README.md`](evals/replay/README.md)；產物 `.claude/workflows/legwork-replay.js` 只在開發時使用，不進版控。

## 寫檔腳本

`.claude/skills/legwork/scripts/save-plan-result.mjs` 把 Workflow 的結果原樣寫進旅行資料夾，不經過模型轉寫，無人值守時也能存檔：

```
node .claude/skills/legwork/scripts/save-plan-result.mjs <Workflow 結果檔> <旅行資料夾>
```

- 結果檔是 Claude Code 背景任務的輸出檔（規劃結果在 `.result`），也接受直接就是規劃結果的 JSON。
- 寫出 `plan-result.json` 與 `requirements.json`（取自結果的 `requirements`）；`status` 為 `ready` 時另寫 `itinerary.json`。其他狀態不寫也不刪 `itinerary.json`，保留上一版。檔案為 tab 縮排、以換行結尾。
- 寫入前驗證 `requirements`、ready 時的 `itinerary` 與 `status`；任何一項不合格就一個檔案都不寫，結束碼非 0，stderr 列出欄位路徑與原因。旅行資料夾不存在時會建立。
- 成功時 stdout 印出 `status：<status>` 與每個寫入的檔案，結束碼 0。
- 原始碼在 `src/save/`，以 esbuild 連同 zod 打包成不依賴 node_modules 的單檔（資料 repo 沒有 node_modules）。改了 `src/save/` 或它引用的 `src/contracts/` 後要執行 `npm run build:save` 並把產物一起 commit；`src/save/save.test.ts` 會比對重新打包的結果。
- 資料 repo 的 `.claude/settings.json` 要在 `permissions.allow` 放行 `Bash(node .claude/skills/legwork/scripts/save-plan-result.mjs:*)`，否則無人值守時寫檔會被權限確認擋下。

## 規劃統計

每一種規劃結果（ready 與各種卡住狀態）都附上 `stats`，由引擎在每次派出 agent 時計數，不採用 agent 自行回報的數字：

- `agents`：整次規劃派出的 agent 總數，結果頂層沒有另一個 agent 數欄位；`integrations`：派出統整員的次數（統整次數）；統整格式修正（見下方「統整格式修正」）派出的 agent 計入 `agents`，但不增加 `integrations`。
- `items`：每個研究項目的 `status`、`totalRounds`、`passedFirstRound`、`agents` 與 `wastedAgents`。撞到上限而中斷的那一輪只算已派出的 agent，一個都沒派出的輪不算。
  - `totalRounds` 是這次規劃累計研究了幾輪，統整退回重查的輪也算；結果 `items[]`（通過與卡住的項目）的 `rounds` 只算最後一次研究審核迴圈（統整退回時重新計算），兩者不同。
  - 最終採用的結果：`status` 為 `passed` 的項目最後一輪通過審核的研究。`passedFirstRound` 只在採用的結果來自這次第 1 輪時為 `true`；第 1 輪通過但被統整退回重查的，即使重查後通過也是 `false`。
  - `wastedAgents`：沒有成為最終採用結果的各輪派出的 agent，包括沒通過審核的輪、通過審核後被統整退回重查的那一輪（研究與審核都算），以及卡住或中斷項目的每一輪。
  - `issues`：項目最後一份審核結果的各級問題條數，沒拿到合格審核結果時為 `null`（見下方「審核問題分級」）。沿用的項目記上次的審核結果。
  - `stopReason`：卡住的項目為什麼停下來，值同結果 `stuck[]` 的 `stopReason`（見下方「停止重查」）；`no-progress` 就是提早停。其他狀態為 `null`。
- 整次的 `wastedAgents`：各項目的 `wastedAgents`，加上統整的無效花費：沒產出行程的統整（統整後仍有缺漏或格式不符）全部算，格式修正的算法見下方「統整格式修正」。
- 修正假設或接續規劃時沿用上次結果的項目 `reused` 為 `true`，`totalRounds` 與 `agents` 都是 0，不重複計入上次的花費；沿用的項目若被統整退回重查，就改計這次的研究，`reused` 為 `false`。
- `information`：ready 時行程中實用資訊、待辦、時間表與雨天備案的 provenance 各狀態筆數（`verified`、`inferred`、`unconfirmed`）；沒有產出行程時為 `null`。

由統計算出的指標（不存進結果）。「項目」只算 `reused` 為 `false` 的。來源覆蓋率不計待確認（`unconfirmed`）：查不到的資訊與假設都會如實標為待確認，計入會讓誠實標示看起來像品質變差，待確認另外看條數。

| 指標                | 算法                                                                 | 目標  |
| ------------------- | -------------------------------------------------------------------- | ----- |
| 首輪通過率          | `passedFirstRound` 為 `true` 的項目 ÷ 項目數                         | ≥ 50% |
| 最終通過率          | `status` 為 `passed` 的項目 ÷ 項目數                                 | ≥ 90% |
| 平均輪數            | `status` 為 `passed` 的項目的 `totalRounds` 平均                     | ≤ 2   |
| 來源覆蓋率          | `information.verified` ÷（`verified` + `inferred`）（只有 ready 有） | ≥ 70% |
| 每次規劃的 agent 數 | `agents`                                                             | ≤ 30  |
| 無效花費比例        | `wastedAgents` ÷ `agents`                                            | ≤ 30% |

## 審核問題分級

審核員一號把問題分成以下幾種，只有前兩種會擋下通過：

| 欄位                | 意思                                             | 處理方式                                                                                                |
| ------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `fixes`             | 阻擋：違反需求、行不通，或官方查得到卻沒查的問題 | 退回重查                                                                                                |
| `questionsForOwner` | 只有擁有者能決定、答案會推翻安排的事             | 項目停下來問擁有者                                                                                      |
| `assumptions`       | 先照假設安排、事後再確認也行得通的事             | 通過；列進規劃結果的假設                                                                                |
| `unobtainable`      | 查不到：官方本來就沒公告的資訊，要附上試過的來源 | 通過；由程式轉成待確認的假設（編號接在 `assumptions` 之後），規劃結果的假設以 `unobtainable: true` 標示 |
| `suggestions`       | 補充建議：不影響可行性、補上會更好的細節         | 通過；由程式以 `${itemId}-s${n}` 加進行前待辦，標為待確認                                               |

需求的達成要靠官方沒公布的資訊時（#78）：需求本身寫了退路且行程照退路安排可行，該需求判達成並依退路寫依據；沒寫退路就依同類設施的常見情況推論安排，查不到的部分寫進 `unobtainable`、需求判達成並註明待確認，都不寫進 `fixes`、不再重查；推論錯了會推翻安排、而且只有擁有者能決定的，仍寫進 `questionsForOwner`。有資料顯示行程明確違反需求（例如官方資料顯示有階梯又沒有替代路線）仍判沒達成。要求研究員逐段查出官方沒公布的細節不屬於 `fixes`。統整員同理：行程已照退路或待確認假設安排的需求算涵蓋，相關段落的 provenance 標為 `unconfirmed` 並在 `note` 說明待確認什麼，不寫進 `gaps`，也不自己新增沒有來源的行程假設。

需求文字可以有不同解讀時（例如「每天要有雨天備案」，當天景點本身在室內算不算），審核員照字面與擁有者的原意判斷，不選比較寬鬆的解讀；真的分不清楚時寫進 `questionsForOwner`、不自行判達成（#86）。統整員沒有這個欄位，且寫進 `gaps` 會觸發一輪解決不了歧義的重查，所以改為照比較嚴格、對擁有者比較保守的解讀安排（例如雨天備案就每天另排），並在相關段落的 provenance `note` 註明採用的解讀；嚴格解讀做不到才寫進 `gaps`。統整員的提示詞也帶著各研究項目的審核標準，標準已接受或列為寫進建議的做法（例如交通的雨天備案路線用估算）不寫進 `gaps`，只有違反需求、統整標準或跨項目衝突才寫；行程照審核標準接受、且不違反需求文字的替代做法安排的需求也算涵蓋；沒有這一條時統整員會退回項目審核已經接受的內容，觸發一輪不必要的重查（#21 sandbox16）。旅行套件把雨天備案的定義（當天景點以外另排的室內地點，室內景點本身不算）同時寫進研究要點、審核標準與統整標準。

防止放水：

- 由程式保證：
  - 任何一條需求的逐條檢查沒達成，就不能通過。
  - 查不到與補充建議一定出現在行程資料：統整員沒合併的審核假設由程式補進 `itinerary.assumptions`，補充建議由程式加進行前待辦；統整員的行前待辦用到補充建議的 id 時，視為統整問題再統整一次。
  - 預算摘要與需求清單的預算比對：缺預算摘要、上限的本國幣別與預算幣別不同、上限超過 `budget.amount` 卻沒有 `overrunReason`、上限沒超過預算卻填了 `overrunReason`、上限低於行程逐筆 `cost`（時間表與交通，只加總與預算同幣別的；kind `lodging` 項目的 `cost` 與機票（`getThere.mode` 為 `flight`）的 `getThere.cost` 不加總，因為預算通常不含）加總、逐筆金額的本國幣別不是預算幣別，都視為統整問題再統整一次。程式分不出機票或住宿記在哪個項目，所以統整員提示詞要求機票與住宿金額只記在 `getThere`（`mode` 為 `flight`）或 kind `lodging` 的項目；若記在其他項目的 `cost`（例如 kind `transit` 的航班項目）仍會被加總，下限檢查可能誤報，只能靠抽查發現。預算摘要的範圍照 `budget.covers`；行程資料沒有預算數字，所以統整員要在 `overrunReason` 寫明超出多少（上限減預算，附幣別）與理由。超支但有理由仍是 ready，規劃回報與網站首頁會顯示超支理由；網站首頁的估計花費依 `Money` 規則本國幣別與當地幣別並列、附匯率日期（#23）。
  - 規劃結果的假設是否含查不到的資訊，依來源判斷（`unobtainable`），不看統整員改寫後的文字。
- 只靠 prompt：
  - 「第 2 輪起的重審聚焦在最近一次審核當時退回的問題與這輪改動的地方」（#90）。程式只在提示詞帶入最近一次合格審核結果對應的研究結果與當時退回的問題（見「聚焦重審」），哪裡改了由審核員自己比對，研究結果的 schema 沒有改動標記；「沒改動的地方新發現的問題寫進 `suggestions`、不寫進 `fixes`」與「研究員只修退回的問題、其他段落維持原樣」都無法由程式檢查，只能靠抽查審核結果與研究結果發現。
  - 「依賴假設的資訊不論在每天行程、實用資訊的預算或其他地方，都要填 `assumptionIds`、標為待確認（`unconfirmed`）並在 `note` 說明，不可標 `inferred`」（#58、#87）。契約只擋得住「填了 `assumptionIds` 卻沒標待確認」，擋不住統整員乾脆不填 `assumptionIds`，只能靠抽查規劃結果發現。
  - 「預算摘要要把餐費估進去」（#23）。程式只能檢查上限與預算、逐筆金額的關係，無法判斷餐費有沒有估進去，只能靠 `includes` 與抽查規劃結果發現。
  - 「需求可有不同解讀時，審核員照字面與擁有者原意判斷，分不清楚就寫進 `questionsForOwner`」（#86）。程式無法判讀需求文字，只能靠抽查審核結果發現選了寬鬆解讀。
  - 「需求可有不同解讀時，統整員照較嚴格的解讀安排並在 provenance `note` 註明」（#86）。程式無法判讀需求文字，只能靠抽查規劃結果發現沒註明或選了寬鬆解讀。
  - 「違反需求的問題只能歸為阻擋」。程式無法判讀問題文字，只能透過「需求逐條檢查要達成」間接擋住，也就是審核員必須同時把相關需求標為達成並附上依據，才可能把違反需求的問題錯放到查不到或補充建議。各級條數記在統計的 `issues`，供抽查時找出這種情況。
  - 「統整員退回要改地點或時間時寫明限制條件、研究員不越界、審核員把越界判 `fixes`，限制內確實找不到才寫進 `questionsForOwner`」（#94）。程式只負責讓重查原因每輪都帶進研究與審核提示詞，無法判讀原因裡有沒有寫限制、研究結果有沒有越界，只能靠抽查重查結果與審核結果發現。
  - 「景點、餐廳、購物與實用資訊（兒科診所與夜間急診）要有仍在營業的佐證、有歇業跡象又沒有能推翻的佐證就不排」（#97、#100）。程式無法判斷一個地點是否仍在營業、來源是否有歇業跡象，也無法判讀統整員有沒有把下游發現的歇業退回或把購物清單的歇業店寫進 `todos`；研究結果沒寫出引用來源上的歇業標示時，要靠審核員自己讀到。只能靠抽查研究結果、審核結果與規劃結果發現漏查。
  - 「需求只差官方沒公布的資訊時判達成」（#78）。程式無法檢查審核員判達成時有沒有把查不到的部分列進 `unobtainable`，只能由提示詞要求，並靠抽查 `issues` 與審核結果發現漏列。

`issues` 只記各項目最後一份審核結果；卡住的項目看它就知道卡在哪一級（未達成的需求、`fixes`、`questionsForOwner`）。

### 停止重查

項目沒通過時會重查，以下情況由程式停下來，標為卡住，結果的 `stuck[]` 與統計都以 `stopReason` 標明原因：

| `stopReason`            | 情況                                                                    |
| ----------------------- | ----------------------------------------------------------------------- |
| `no-progress`           | 提早停：連續兩輪合格審核結果之間沒有進展，輪數還沒用完就停              |
| `max-rounds`            | 輪數用完（`maxRounds`）仍沒通過                                         |
| `owner-questions-only`  | 需求都達成、沒有 `fixes`，只剩要問擁有者的問題，重查解決不了            |
| `aborted`               | 研究流程異常中止                                                        |
| `dependency-not-passed` | 它依賴的項目沒有通過審核，這個項目沒有研究（`rounds` 為 0、沒派 agent） |

沒有進展的判斷：這一輪與上一輪都拿到合格的審核結果，而且兩輪沒達成的需求（依適用需求逐條檢查）完全相同。有需求變成達成，或出現新的沒達成需求（研究員改了安排），都照常重查到輪數上限。

- `fixes` 條數不列入判斷：研究員換了安排之後，審核員常挑出新的問題，條數變多不代表沒有進展（沙箱實跑見 `docs/experiments/14-sandbox-plan-run.md`）。
- 上一輪需求都已達成、只剩 `fixes` 時無從比較，照常重查到輪數上限。

研究員或審核員沒回傳合格結果的那一輪不參與比較，下一輪也因此沒有比較基準；統整退回重查是新的研究審核迴圈，不和退回前的輪比較。最後一輪沒有進展時算 `max-rounds`。

### 聚焦重審（#90）

沙箱實跑（`docs/experiments/14-sandbox-plan-run.md`）發現每輪都從頭審整份研究，研究員每重寫一次就多一批可以挑的新細節，項目不收斂。所以同一次研究審核迴圈的第 2 輪起，只要有之前合格的審核結果可以比對，就改成聚焦重審：

- 審核提示詞帶入最近一次合格審核結果對應的研究結果與當時退回的問題（`fixes`，或未達成的需求），由審核員比對這輪改了哪裡，重點看退回的問題有沒有修好、改動的地方有沒有新問題。
- 需求照樣每輪逐條檢查。重審時 `fixes` 只能放三種問題：當時退回、這輪沒修好的；這輪改動的地方的問題；沒改動、但違反需求（`met: false`）的內容。研究員這輪換掉或新增的景點、路線算改動，照完整標準審（審核標準與完整的 `fixes` 分級）。沒改動的地方其他新發現的問題（官方查得到卻沒查、旺季人潮沒算、審核標準的細節）一律寫進 `suggestions`，不寫進 `fixes`。
- 提示詞最後（一般分級規則之後）附「重審的優先規則」，明寫與前面的規定衝突時以它為準：開頭的「不確定就判不通過」與分級規則裡「官方明明查得到卻沒查」算 `fixes`，在沒改動的地方都不適用。
- 研究提示詞要求只修正上一輪要修正的問題、其他段落維持原樣；問題本身需要換景點或換路線時才換。研究員沒回傳合格結果、或審核員格式不合格的下一輪，只要有比對基準仍加這個指示（那一輪的審核仍是聚焦重審）；退回問題是格式錯誤訊息加上還沒解決的問題（最近一次審核退回的；還沒有合格審核時，是一開始帶進來的問題，例如統整退回、`revise`、接續、依賴項目重查），因為下一輪的審核會檢查它們。
- 第 1 輪（包含統整退回、`revise`、接續觸發的重查）照完整標準審。上一輪審核格式不合格時，拿最近一次合格的審核結果和對應的研究結果比對；都沒有就照完整標準審。
- 重查原因（#94）：重查的項目（統整退回、依賴項目重查、`revise`、接續）把一開始帶進來的原因保留整個迴圈，研究提示詞與審核提示詞每一輪都顯示（含沒有比對基準的第 1 輪）；統整退回項目改地點或時間時，統整員要在問題裡寫明限制條件（地點範圍、時段、要接上的前後行程）。研究員不能違反原因裡寫明的限制，限制內找不到時照實寫明試過什麼；「上一輪要修正的問題」不重複列出已在重查原因裡的條目。
- 審核員檢查重查原因有沒有修好，沒修好判 `fixes`；不是每條原因都有限制條件，只有明確寫明限制條件的原因才檢查越界，越界判 `fixes`，且聚焦重審時 `fixes` 多第四種：違反限制條件的內容。只有原因明確寫明限制條件、研究員照實寫明試過什麼且做法合理時，限制內確實找不到才改寫進 `questionsForOwner` 由擁有者決定，不取代「官方明明查得到卻沒查」的 `fixes`。
- 只改提示詞，研究結果的 schema 沒有變。

## 統整格式修正

統整員回傳的結果格式不合格時（#84）：同一次統整內，把原本的統整指示、統整員上一次回傳的結果與驗證錯誤（欄位路徑：訊息）一併交給統整員，請它只修正這些問題並回傳完整結果。每次統整最多修正 1 次（引擎內的固定上限，不是 Workflow 參數），不佔用 `maxIntegrationPasses`；派出的 agent 計入 `maxAgents` 與規劃統計，用完 agent 時照常停下。修正後合格就照常審核涵蓋；仍不合格時，結果的 `unresolved` 逐條列出 `統整員回傳的結果不符合格式：<欄位路徑>：<訊息>`，下一次統整的提示也會帶著這些錯誤。

統計口徑：修正成功時，第一次格式不合格的那個統整 agent 算進整次的 `wastedAgents`（修正後的那個是採用的結果，不算）；修正後仍不合格時兩個都算。`integrations` 只算統整次數，格式修正不增加。

## 依角色選模型

研究員、審核員、統整員可以各用不同模型（選擇的原則與量測結果見 `docs/model-selection.md`），每個角色的 `agentType` 與 `effort` 集中在 `src/engine/roles.ts`。Workflow 的 `agent()` 沒有 model 選項，模型由 `agentType` 指向的 `.claude/agents/legwork-*.md` frontmatter 的 `model` 決定。下表是說明，要改模型請改定義檔，不是改表格：

| 角色   | agentType            | 模型              | effort |
| ------ | -------------------- | ----------------- | ------ |
| 研究員 | `legwork-researcher` | `claude-opus-5-5` | 不指定 |
| 審核員 | `legwork-reviewer`   | `claude-opus-5-5` | `high` |
| 統整員 | `legwork-integrator` | `claude-opus-5-5` | `high` |

研究員曾試用 `claude-sonnet-5-5`，以及 Sonnet 搭配 effort `xhigh`，沙箱量測的查證比例都明顯低於 Opus，後者每輪研究的花費還比 Opus 高，所以維持 Opus。研究員也試過 Opus 搭配 effort `medium`，品質沒掉，但每輪研究的花費幾乎不變，所以 effort 維持不指定。見 `docs/experiments/14-sandbox-plan-run.md`「依角色選模型的量測」「研究員改用 Sonnet 搭配 xhigh 的量測」與「研究員 Opus 搭配 medium 的量測」。

三個定義檔放在本 repo 的 `.claude/agents/`，是資料 repo 的 payload。frontmatter 不寫 `tools`，研究員才能使用 WebSearch 與 WebFetch。`src/engine/roles.test.ts` 檢查定義檔存在、`name` 與設定一致、`model` 符合上表。

資料 repo 缺少定義檔時，實測派出那個角色的 agent 會立即失敗（錯誤「agent type '…' not found」，那一次不花 token），但後果依角色不同，所以由 skill 的開始前檢查先擋下：

- 缺研究員或審核員的定義檔：錯誤在引擎內被平行執行吞成「研究流程異常中止」，看不出是缺定義檔。
- 缺統整員的定義檔：研究與審核會先照常跑完並花掉 token，到統整時整個 Workflow 才失敗。

## 引擎 skill

`.claude/skills/legwork/SKILL.md` 是擁有者在資料 repo 說「我要規劃一趟旅行」時使用的引擎 skill：分輪追問、確認需求清單後以名稱執行 `legwork-plan`，結果由寫檔腳本（見「寫檔腳本」）寫進 `trips/<出發 YYYY-MM>-<目的地 slug>/`（`requirements.json`、`itinerary.json`、`plan-result.json`）並 commit。

- 規劃卡住（ready 以外的結果）時只寫 `requirements.json` 與 `plan-result.json` 並 commit，訊息標明「規劃卡住，等擁有者回答」；不寫 `itinerary.json`，網站不會發布半成品；已有上一版 ready 行程的旅行再規劃卡住時保留舊的 `itinerary.json`，網站維持上一版完整行程，並告訴擁有者「網站上仍是上一版行程，新的規劃卡住等你回答」。擁有者回答後，skill 把答案整理成需求、重新確認，再以 `resume` 接續，只重跑卡住與受影響的項目。

- 套件放在 skill 目錄的 `packs/travel.json`，有「景點與時段」（`sights`）與「交通」（`transport`，依賴 `sights`）兩個研究項目：交通在景點通過後查住宿與景點之間、景點之間的路線與時間、交通票券與往返機場；需求有提到時（例如推嬰兒車、行動不便）才查無階梯動線，需求寫了查不到時的退路（例如改搭計程車）才查退路的車程與車資，雨天備案的路線只寫交通方式與概略時間（可以用距離和平均車速估算並註明），票券只比較不買與最常見的 2～3 種；交通的審核只擋會讓行程走不通的問題，其他細節寫進建議，阻擋與建議的清單見套件裡交通的 `rubric`（#19 沙箱實跑時交通每輪都被挑出新細節而卡住）；景點、餐廳、購物與實用資訊（只限兒科診所與夜間急診）都用同一個標籤與同一份定義（#97、#100）：要有仍在營業的佐證（官方網站，或官方社群 6 個月內有日期的貼文，或官方售票或訂位頁），沒有就標「仍在營業未確認」（統整時寫在該筆的 note 或 rainPlan 的 detail，provenance 也標 unconfirmed）；有歇業跡象又沒有能推翻它的佐證時，景點、餐廳與實用資訊改找其他地點，購物清單是擁有者給的、不自行換店，該店不排進時間軸也不列為有空再去，報告寫明歇業依據，統整員再把它寫進 `todos` 請擁有者出發前確認或從清單拿掉；這三個詞的定義在四個項目的 `researchBrief` 與 `rubric` 各寫一份相同的文字（研究員與審核員只看得到自己項目的文字，統整員只看得到各項目的 `rubric`）；其他項目的研究結果發現某個項目排定的地點有歇業跡象、該項目又沒有能推翻的佐證時，由統整員寫進 gaps 退回該項目改排，有佐證就在 provenance note 並列兩邊的依據；景點的交通與時間改由交通項目負責，景點的排程要留午餐與晚餐各約 1 小時，吃完晚餐要能在回住宿時限前回到住宿（移動時間可以估算）；另有「餐廳」（`restaurants`，依賴 `sights`，與交通平行）：每天一家午餐與一家晚餐，在當天景點或住宿附近；目的地在日本時以 Tabelog 為主，但只少量讀英文版的個別店家頁、不讀日文版，讀到 403 或驗證頁就停止並改用其他來源（依據見 `docs/experiments/3b-review-platforms.md`）；審核同樣只擋會讓行程走不通或資訊不可信的問題，阻擋與建議的清單見套件裡餐廳的 `rubric`；統整員的午餐與晚餐採用餐廳項目的結果，刷評價疑慮與營業未確認要寫在該餐的說明，早餐與點心不查、不算缺口；需求有提到推嬰兒車或行動不便時，餐廳也要查嬰兒車能否推進店內；另有四個項目：「購物」（`shopping`，依賴 `sights` 與 `restaurants`）只依擁有者提供的購物清單查，沒有清單就寫「需求沒有購物清單，不查」，排得進既有空檔的店才進時間軸（`kind: "shopping"`），排不進的列為「有空再去」並寫附近的已排定景點或區域與概略所需時間，不更動景點時段，需求有提到推嬰兒車或行動不便時也查嬰兒車能否推進店內與無階梯動線；「實用資訊」（`practical`，依賴 `sights`）查住宿與景點的當地語言地址、住宿附近 1 家兒科與 1 家夜間急診、本國代表處與當地緊急電話，每項附來源，只給區域沒有確切住宿地址時標「待擁有者提供」；「票券預購」（`tickets`，依賴 `sights` 與 `transport`）只列非預購不可的票（必須預約、要指定日期或時段、常賣完，現場買得到的不列），只查交通項目已決定要買的票券（含交通項目排定的路線中需要指定席、常賣完的車票，例如新幹線指定席，不重新比較要不要買）與已排定景點的票，寫明開賣時間、官方購票連結（官方網站，或官方網站指定或連結的售票管道，非官方的代售與轉售不算）與是否實名（官方沒有說明就寫「官方未說明」並列出試過的來源），實名只寫要準備哪些資料、不收集或保存實際個人資料，查不到開賣時間時標為推論並說明，研究員不登入、不加入購物車、不付款，不需要預購時寫「沒有需要預購的票券」而不是缺口，統整員把每張票寫進 `todos`（`salesOpenAt` 只有日期填 `YYYY-MM-DD`、有時刻用帶時差的格式而不是時區名稱，加 `links`、`detail`，推論的開賣時間 provenance 標 unconfirmed；研究顯示現場買得到的票與交通項目沒決定買的交通票券不寫進 `todos`）（#20）；「天氣與氣候」（`weather`）查旅行期間的歷年氣候與穿著建議，統整員填入每天 `weather`（`kind: "climate"`），每日預報不在此範圍；問卷多了「購物清單」與「旅遊保險理賠電話」兩題選填，擁有者提供的資訊（例如理賠電話）在研究結果與行程的 provenance 都以 `{ requirementId }` 當來源（可標 verified；統整時檢查行程裡的需求編號必須存在於需求清單，否則統整不通過）；研究員回傳的格式不符時，下一輪會看到是哪個欄位不符；`src/skill/travel-pack.test.ts` 檢查它符合套件契約。
- 開始前檢查也會確認寫檔腳本存在、`.claude/settings.json` 放行該腳本。
- 開始前檢查會確認資料 repo 有 `.claude/agents/legwork-researcher.md`、`legwork-reviewer.md`、`legwork-integrator.md`。
- Workflow 無法使用時 skill 會停止並說明條件，不改用其他方式。

## 行程網站

由一份行程資料（`itinerary` 格式）建置靜態網頁，不需要 JavaScript 就能完整閱讀：

```bash
npm run build:site -- <行程資料.json> <輸出目錄>
# 例如
npm run build:site -- fixtures/contracts/itinerary/valid/tokyo-family.json dist/site
```

- 目前只產生首頁 `index.html`，逐日列出每個時間軸項目。
- 行程資料不合格時以結束碼 1 失敗，列出每個欄位路徑與原因，且不寫入任何檔案；缺少參數時以結束碼 2 印出用法。
- 程式在 `src/site/`：`render.ts` 的 `renderSite` 決定網站有哪些頁面，新增每日頁、實用資訊頁時在這裡加；組 HTML 一律用 `html.ts` 的 `html` 樣板標籤，插入的文字會自動跳脫。
- 建置指令會先用 esbuild 在記憶體中打包 `src/site/build.ts` 再執行，因為 Node 的型別剝除無法把 `./x.js` 的 import 對應到 `.ts` 原始檔。

## 天氣更新

`src/weather/` 更新行程資料每一天的 `weather` 欄位，資料來源是 Open-Meteo（免 key，限非商業用途）：

- `updateWeather(itinerary, { now, source })`：以目的地時區（`trip.destination.timeZone`）計算今天；今天起 16 天內（含今天）寫入每日預報，之後的日子寫入最近 10 個已有歷史資料年份的同日平均（最高溫、最低溫、降雨量）；只平均溫度有值的年份，`summary` 寫出實際用到的年數與年份範圍（例如「近 7 年（2018–2025）同日平均」），沒有任何年份有值的日子不寫入。今天以前的日子保留原資料。
- 回傳 `status`：
  - `updated`：至少一天已更新；部分日子沒更新時原因列在 `problems`。
  - `failed`：沒有任何一天更新（例如預報與歷史來源都失敗），原樣回傳，原因列在 `problems`。排程以此判斷這次更新整個失敗。
  - `trip-ended`：目的地今天已過結束日，原樣回傳。
  - `no-coordinates`：目的地沒有座標，無法查詢。
- `problems` 列出沒能更新的日子或來源與原因，那些日子保留上一次的資料。更新後的資料不符合 itinerary 契約時整份不寫入，狀態為 `failed`。
- `createOpenMeteoSource({ fetch, now })`：以 Node 的 `fetch` 呼叫 forecast API 與 historical archive API。自動測試只用假時鐘與假來源，不連網路；每日排程另見 #33。

## 持續整合

`.github/workflows/ci.yml` 會在 pull request 與 push 到 main 時依序執行 lint、型別檢查與測試，結果顯示在 PR 的檢查欄位。

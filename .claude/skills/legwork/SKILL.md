---
name: legwork
description: Legwork 規劃引擎。擁有者在資料 repo 說「我要規劃一趟旅行」「幫我排行程」或輸入 /legwork 時使用：分輪追問需求、產出需求清單請擁有者確認，確認後以名稱執行 Workflow `legwork-plan`，把結果寫進該趟旅行的資料夾並 commit。
---

# Legwork 規劃引擎

你在擁有者的**私有資料 repo** 裡工作。流程固定為：追問 → 需求清單 → 擁有者確認 → Workflow → 寫檔與 commit。研究、審核、統整只能交給 Workflow `legwork-plan`，你自己不做研究、不排行程。

整個流程對擁有者說的話、需求清單的文字與 commit 訊息一律用繁體中文（臺灣）；地點名稱並列當地原名。

## 0. 開始前檢查

- 確認目前目錄是 git repo，且有 `.claude/workflows/legwork-plan.js`。
- 確認有 `.claude/agents/legwork-researcher.md`、`legwork-reviewer.md`、`legwork-integrator.md`；Workflow 依這三個 agent 類型選模型，缺任何一個 Workflow 都會出錯。
- 確認有 `.claude/skills/legwork/scripts/save-plan-result.mjs`（寫檔腳本）。
- 確認你有 Workflow 工具。
- 確認 `.claude/settings.json` 的 `permissions.allow` 含 `Bash(node .claude/skills/legwork/scripts/save-plan-result.mjs:*)`；沒放行時無人值守寫不了檔。
- 確認 `.claude/settings.json` 的 `permissions.allow` 含 `WebSearch` 與 `WebFetch`。Workflow 裡的研究員無法跳出權限確認，沒放行就查不到任何來源，每一輪審核都會因缺來源而不通過。
- 任一項不成立就照「Workflow 無法使用時」停止，不要先開始追問。

## 1. 分輪追問

題庫在本 skill 目錄的 `packs/travel.json`（`intakeQuestions`）。依題庫追問，必要時補問，擁有者已經說過的不要再問。

- 每輪最多 5 題。第一輪問行程與家庭（目的地與日期、同行人數與小孩年紀、住宿、午睡、預算），第二輪才問細節（每日節奏、行動限制、偏好）。
- 每題給 2～3 個選項，標出推薦的那個，並各用一句話說明對行程的影響。擁有者也可以不選、直接回答。
- 題庫有兩題選填：購物清單（沒有就不查）與旅遊保險理賠電話（可以略過），擁有者沒有就不要追問。
- 用擁有者的語言提問，問的是生活需求，不是技術選擇。
- 所有關鍵答案都有了就停止追問，進入下一步。

### 個資

- 小孩只記**年紀**。
- 擁有者提供名字、護照號碼、身分證字號、生日、電話、email、住家地址等規劃用不到的個資時：
	- 立刻提醒「這項資料規劃用不到，我不會記下來，也不會寫進 repo」。
	- 不把它寫進任何檔案、需求清單、Workflow 的 args 或 commit 訊息；之後的回覆也不要複述。
	- 需要的只是由它推得的資訊時（例如由生日推年紀），只保留推得的結果。

## 2. 需求清單與確認

把答案整理成需求清單，格式是 requirements 契約：

```json
{
	"requirements": [
		{ "id": "trip-dates", "text": "2027-03-27 從台灣出發、2027-04-02 回程，目的地東京", "appliesTo": ["*"] },
		{ "id": "kid-nap", "text": "小孩 4 歲，每天 13:00–15:00 回飯店午睡", "appliesTo": ["*"] },
		{ "id": "max-two-sights", "text": "每天最多 2 個主要景點", "appliesTo": ["sights"] }
	],
	"budget": { "amount": 80000, "currency": "TWD", "covers": "機票與住宿以外的所有花費" }
}
```

- 每條需求是可以檢核的一句話，目的地與日期也寫成一條需求。
- `id` 用小寫英數與連字號，不可重複。
- `appliesTo` 只能是 `["*"]`，或 `packs/travel.json` 裡 `items` 的 id（目前有 `sights` 景點與時段、`transport` 交通、`restaurants` 餐廳、`shopping` 購物、`practical` 實用資訊、`tickets` 票券預購、`weather` 天氣與氣候）。寫了套件沒有的項目，統整時永遠無法涵蓋。
- 需求要對應到負責查的項目：景點、開放時間、人潮、雨天備案、每日景點數寫 `["sights"]`；路線、移動時間、往返機場、交通票券寫 `["transport"]`；票券預購的需求（要預購的票、開賣時間、實名）寫 `["tickets"]`；推嬰兒車或行動不便的無階梯需求要涵蓋會去的地方，`appliesTo` 含 `sights`、`transport`、`restaurants`、`shopping`（或用 `["*"]`）；同時影響兩者的（例如午睡、出門與回住宿的時間）寫 `["*"]`。目的地與日期等整趟旅行都適用的事實一律寫 `["*"]`，這樣沒有專屬需求的項目（例如天氣，或沒有購物清單時的購物）也一定有一條適用的需求。購物清單寫 `["shopping"]`；旅遊保險理賠電話等擁有者提供的資料寫 `["practical"]`，不要寫 `["*"]`；住宿的區域或地址要含 `practical`（實用資訊要用住宿位置找附近的醫療機構），例如 `["transport", "practical"]`；出發地與本國（實用資訊找代表處要用）要寫在適用 `practical` 或 `*` 的需求，例如整趟適用的需求寫「從台灣出發」。每個項目至少要有一條適用的需求，否則 Workflow 會拒絕執行。
- `transport` 依賴 `sights`：景點審核通過後才研究交通，景點被重查時交通也會跟著重查，所以規劃時間會比只有景點長。
- 除了 `requirements` 與 `budget` 不要加其他欄位。

### 先找需求彼此的矛盾

給擁有者確認之前，逐天對照需求，找出同時做不到的地方。只對照需求本身，不研究、不派 agent，例如：

- 抵達日：降落時間加上入境、前往住宿的時間，和當天的午睡、出門時間、景點數是否衝突。
- 回程日：起飛前要抵達機場的時間，和當天的午睡、景點、退房是否衝突。
- 每天：出門與回住宿的時間、午睡時段、每日景點數，三者能不能同時成立。
- 預算與明確要求的付費項目（例如樂園）、每日的花費上限是否衝突。

有衝突時，在清單前先把每個衝突講清楚：寫出是哪兩條需求、哪一天、差多少時間，並附 2～3 個解法選項，標出推薦的那個與對行程的影響。擁有者決定後更新需求清單，再請擁有者確認。沒有衝突時直接給清單，不要為此多問任何問題。

用條列把需求清單給擁有者看，請擁有者明確確認或修改。**擁有者明確說確認之前，不可呼叫 Workflow。** 擁有者修改後，重新給完整清單再確認一次。

## 3. 執行 Workflow

確認後以名稱呼叫，不要內嵌腳本，也不要用 `scriptPath`：

```
Workflow({ name: "legwork-plan", args: { requirements, pack, now } })
```

- `requirements`：擁有者確認的需求清單。
- `pack`：`packs/travel.json` 的內容，原樣傳入。
- `now`：目前時間，含時區的 ISO 8601（例如用 `date --iso-8601=seconds` 取得 `2027-01-10T21:05:00+08:00`）。

### 接續卡住的規劃

擁有者回答了上次卡住的問題（見第 4 步「其他 `status`」）時，改用接續方式執行，只重跑卡住與受影響的項目：

```
Workflow({ name: "legwork-plan", args: { requirements, pack, now, resume: { requirements: previousRequirements, items } } })
```

- `requirements`：加入擁有者答案後、重新確認過的需求清單。
- `resume.requirements`：旅行資料夾 `plan-result.json` 的 `requirements`（上次規劃實際用的需求清單，與 `requirements.json` 相同）。
- `resume.items`：`plan-result.json` 的 `items` 中 `status` 為 `passed` 的項目，原樣傳入，不要改寫（每個項目的 `researchedAt` 是它的研究時間）。
- 要沿用的項目中只要有一個研究時間超過 14 天，Workflow 就整份重新規劃（結果的 `resume.status` 為 `expired`，`resume.stale` 列出過期的項目與研究時間），照實告訴擁有者這次沒有沿用，以及是哪個項目過期。

Workflow 回報「輸入不合格」時，訊息會指出 `args.` 開頭的欄位路徑：修正後重新給擁有者確認，再執行一次。

### Workflow 無法使用時

以下任一情況都要**停止**，說明原因與需要的條件，不改用其他方式（不自己研究、不派 subagent、不內嵌腳本、不產出沒經過審核的行程）：

| 狀況 | 告訴擁有者 |
| --- | --- |
| 沒有 Workflow 工具 | 需要支援 Workflow 的 Claude Code；Pro 方案要在 `/config` 開啟 Dynamic workflows |
| `Workflow "legwork-plan" not found`，或沒有 `.claude/workflows/legwork-plan.js` | 資料 repo 要有 `.claude/workflows/legwork-plan.js`；剛加入的話要開新的工作階段才會載入 |
| 缺少 `.claude/agents/legwork-researcher.md`、`legwork-reviewer.md` 或 `legwork-integrator.md` | 資料 repo 要有這三個 agent 定義檔（Workflow 依它們選模型）；剛加入的話要開新的工作階段才會載入 |
| 被拒絕，或 `Review dynamic workflow before running` | 在資料 repo 的 `.claude/settings.json` 的 `permissions.allow` 加入 `Workflow(legwork-plan)`；互動模式也可以在審閱畫面選「don't ask again」 |
| 沒有寫檔腳本，或 `.claude/settings.json` 沒放行它 | 資料 repo 要有 `.claude/skills/legwork/scripts/save-plan-result.mjs`，並在 `permissions.allow` 加入 `Bash(node .claude/skills/legwork/scripts/save-plan-result.mjs:*)`，改完要開新的工作階段 |
| `.claude/settings.json` 沒放行 `WebSearch`、`WebFetch` | 在 `permissions.allow` 加入 `WebSearch` 與 `WebFetch`，改完要開新的工作階段 |
| 其他錯誤 | 原樣轉述錯誤訊息 |

## 4. 依結果處理

不論哪一種 `status`，都先用一兩句話依結果的 `stats` 告訴擁有者這次的花費與通過情形，數字照抄 `stats`，不要自己估算：

- 派了幾個 agent（`stats.agents`）。
- 這次有研究的項目（`stats.items` 中 `reused` 為 `false` 的）有幾個第 1 輪就通過（`passedFirstRound`）、幾個最終通過（`status` 為 `passed`）。修正假設或接續規劃時沿用上次結果的項目（`reused` 為 `true`）另外說明是沿用。

例如：「這次派了 9 個 agent；3 個項目中 2 個第 1 輪就通過，3 個最終都通過。」

### `status` 為 `ready`

1. 旅行資料夾：`trips/<出發年月 YYYY-MM>-<目的地英文小寫 slug>/`，出發年月取 `itinerary.trip.startDate`，slug 只用小寫英數與連字號，例如 `trips/2027-03-tokyo/`。資料夾已存在時，先問擁有者要不要覆蓋；接續規劃時寫回上次卡住時的同一個資料夾，不用再問。
2. 用寫檔腳本寫檔，不要自己手抄或轉寫結果。結果檔只能是 Workflow 背景任務的輸出檔路徑，不要自己存檔或轉寫：

	```
	node .claude/skills/legwork/scripts/save-plan-result.mjs <Workflow 結果檔> <旅行資料夾>
	```

	腳本寫入 `plan-result.json`（完整結果，之後修正假設要用）、`requirements.json`（這次用的需求清單）與 `itinerary.json`。寫入是全有或全無：結果不合格或寫入途中失敗時，結束碼非 0，資料夾裡原有的檔案維持原樣、不留暫存檔。唯一的例外是還原舊檔也失敗，這時 stderr 會列出舊內容所在的備份檔（`.<檔名>.<數字>.bak`）：不要 commit 這個資料夾，請擁有者處理。把 stderr 列出的問題原樣告訴擁有者並停止，不要自己補寫。

	**這個指令要單獨執行**，不要在後面接 `;`、`&&`、`|`、`echo`、`ls` 等其他指令，否則不符合權限規則，無人值守時會被拒絕。
3. 只 `git add` 這個資料夾並 commit，訊息例如 `feat(trip): 新增 2027-03 東京行程`。不要 push。
4. 先看 `itinerary.budgetSummary`：`high.home.amount` 超過需求清單的 `budget.amount` 時（此時必有 `overrunReason`），回報的**第一段**就說明超支金額（上限減預算，含幣別；`overrunReason` 也應寫明超出多少）與 `overrunReason` 的理由，讓擁有者決定接不接受；沒超支則說明估計花費區間（`low`～`high` 的 `home`）與 `includes`。接著告訴擁有者資料夾位置，並列出結果中的 `assumptions`（`text`），請擁有者確認這些假設是否正確；`unobtainable` 為 `true` 的是官方沒公告、查不到的資訊，出發前要再確認。另外說明行前待辦中 id 為 `<項目>-s<n>` 的是審核員的補充建議。

### 其他 `status`（規劃卡住）

1. 旅行資料夾與 ready 相同，出發年月取需求清單中的出發日期。用同一支寫檔腳本寫檔：卡住時腳本只寫 `plan-result.json` 與 `requirements.json`，**不寫 `itinerary.json`**，網站才不會發布半成品；資料夾裡已有上一版 ready 的 `itinerary.json`（再規劃時卡住）時不動它、不刪除，網站維持上一版完整行程。結束碼非 0 時處理方式與 ready 相同。
2. 只 `git add` 這個資料夾並 commit，訊息標明卡住，例如 `chore(trip): 2027-03 東京規劃卡住，等擁有者回答`。不要 push。
3. 保留了上一版 `itinerary.json` 時，明確告訴擁有者：「網站上仍是上一版行程，新的規劃卡住等你回答。」
4. 把問題**一次**整理給擁有者：

	- `needs-owner-input`、`agent-limit-reached`：逐一列出 `stuck` 的 `itemId`、`questions`（要問擁有者的）與 `problems`（卡住的原因），並依 `stopReason` 說明為什麼停下來：`no-progress` 是連續兩輪沒有進展而提早停、`max-rounds` 是重查輪數用完、`owner-questions-only` 是只剩要問擁有者的問題、`aborted` 是研究流程異常中止、`dependency-not-passed` 是它依賴的項目（例如交通依賴的景點）沒有通過審核，所以沒有研究，先解決被依賴的項目；`agent-limit-reached` 另外說明 agent 數量已達上限，並列出 `items` 中 `status` 為 `interrupted`（還沒研究完）的 `itemId`。
	- `needs-owner-decision`：逐一列出 `unresolved` 的 `itemId` 與 `problem`。

擁有者回答後：

1. 把答案整理成需求加進需求清單：`appliesTo` 指向卡住的項目（`itemId`），答案影響全部項目時用 `["*"]`。修改既有需求時保留原本的 `id`。
2. 給擁有者看完整的需求清單並重新確認。
3. 照第 3 步「接續卡住的規劃」執行 Workflow，再依結果回到第 4 步。

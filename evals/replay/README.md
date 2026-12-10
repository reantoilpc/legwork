# 回歸案例

過去實跑發現的失敗，固定成可以重放的案例。改了審核或統整的提示詞、審核標準之後，用目前的程式碼與目前的領域套件重放，由程式判定這次有沒有再犯，不用人工重新讀一輪輸出。

## 什麼是回歸案例

一個案例是 `evals/replay/cases/<案例 id>.json`，檔名（不含 `.json`）必須等於案例的 `id`。內容只放**固定輸入**與**預期結果**，不放提示詞，也不放套件快照：

- 提示詞由目前的引擎（`reviewPrompt`、`integrationPrompt`）與目前的 `.claude/skills/legwork/packs/travel.json` 重建，所以測到的一定是工作目錄裡現在的版本。
- 審核案例重放「第一輪審核」（沒有重查原因、沒有比對基準），統整案例重放「第一次統整」（沒有上次未解決的問題）。
- agent 的角色、`effort` 與輸出 schema 與引擎完全相同。

共同欄位：`id`、`title`、`source`（來自哪一次實跑或哪個 issue）、`requirements`（需求清單）、`expectations`（至少 1 條）。

| `stage`     | 另有的欄位                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review`    | `itemId`（被審的研究項目）、`research`（要審的研究結果）、`dependencies`（依賴項目已通過審核的研究結果，鍵為項目 id，必須剛好是目前套件裡該項目的 `dependsOn`） |
| `integrate` | `now`（含時區的時間）、`items`（`plan-result.json` 的 `items` 中 `status` 為 `passed` 的項目，必須剛好是目前套件的全部項目）                                    |

### 預期結果（expectations）

| `kind`                                           | 階段      | 意思                                                                                                                                                                                           |
| ------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outcome` `{ expected: "passed" \| "rejected" }` | review    | 審核結果通過或退回。判斷與引擎相同：先過 `validateVerdict`，審核員自稱通過、而且每條適用需求都有符合的逐條檢查才算通過                                                                         |
| `check` `{ requirementId, met }`                 | review    | `met: true` 要有該需求 `met` 為 true 的逐條檢查；`met: false` 時 `met` 為 false 或根本沒有那一筆都算（引擎把沒有逐條檢查當成沒達成）；需求必須適用於該項目                                     |
| `mentions` `{ fields, anyOf }`                   | review    | `fields`（`fixes`、`questionsForOwner`、`assumptions`、`suggestions` 其中幾個）裡，有一條字串包含 `anyOf` 任一個字串（不分大小寫）                                                             |
| `notMentions` `{ fields, anyOf }`                | review    | 同上（不分大小寫），但是不能有任何一條包含                                                                                                                                                     |
| `gap` `{ itemId, anyOf? }`                       | integrate | 引擎會退回這個項目（統整員在 `gaps` 列了它，或適用於它的需求沒在 `coveredRequirementIds`）；給了 `anyOf` 時，退回的問題文字要包含其中一個（不分大小寫）；`itemId` 必須是套件的項目，不能是 `*` |
| `noGap` `{ itemId }`                             | integrate | 引擎不會退回這個項目（`gaps` 沒列它，適用於它的需求也都有涵蓋）                                                                                                                                |
| `manual` `{ note }`                              | 兩者      | 程式不判定，只在輸出裡列出備註，要人對照原始輸出判斷                                                                                                                                           |

## 怎麼執行

> **每次執行前都要先重新建置。** 提示詞與套件是在 `npm run build:replay` 當下內嵌進產物的；忘了重建，測到的就是舊版。Workflow 腳本不能讀檔，所以執行時沒辦法檢查產物是否過期。

1. 產生 Workflow（只在開發這個 repo 時用，產物不進版控，資料 repo 不會有它）：

   ```
   npm run build:replay
   ```

   產物 `.claude/workflows/legwork-replay.js` 會內嵌建置當下的套件與全部案例檔；改了提示詞、套件或案例後一定要重新建置。建置時案例不合格（契約、案例 id 與檔名、項目或需求編號對不上目前的套件）會直接失敗。

2. 請 Claude 用 `scriptPath` 指向 `.claude/workflows/legwork-replay.js` 的絕對路徑執行 Workflow，不要用名稱 `legwork-replay`。實測（#80，2026-12-10）建置完 14 秒內用名稱呼叫，跑到的是上一次建置的產物；過幾分鐘再用名稱呼叫才是新的。`scriptPath` 每次都直接讀檔。參數：

   | 參數    | 預設     | 說明                                             |
   | ------- | -------- | ------------------------------------------------ |
   | `cases` | 全部案例 | 要跑的案例 id 陣列                               |
   | `runs`  | 1        | 每個案例重放幾次；LLM 輸出不穩定時用來看通過比例 |

   不認得、重複的案例 id 或不合格的參數，會在派出任何 agent 之前就停下。

3. `npm test` 會檢查所有案例檔合格、提示詞確實用目前的套件重建、各種預期結果的判定與重放流程（以假 agent，不花錢）。

### 費用與沙箱規則

重放會派出真的 agent。一個審核案例約 US$1–2 一次（#97 的探針：一位審核員，約 83k tokens）；統整案例的費用還沒量過。

### 現有案例與估算費用

| 案例 id                     | 階段   | 保護什麼                                                            | 每次估算費用            |
| --------------------------- | ------ | ------------------------------------------------------------------- | ----------------------- |
| `sights-closed-rain-backup` | review | 景點審核要挑出已歇業的雨天備案（#97 實跑沒挑出的 まるごとにっぽん） | 約 US$1–2（一位審核員） |

費用的依據：審核案例取自 #97 探針量到的一位審核員約 83k tokens，約 US$1–2；`sights-closed-rain-backup` 第一次重放用了約 75k tokens（見 `docs/experiments/14-sandbox-plan-run.md`「回歸案例第一次重放」一節）。統整案例的費用還沒量過，新增統整案例時在表中寫「未量測」。

派出的 agent 數 = 案例數 × `runs`。**超過 1 個 agent 的執行，要先估算費用並取得擁有者同意才能跑。**

### 輸出怎麼看

每個案例一筆，每一行 `log` 是 `<案例 id>：<通過次數>/<總次數> 次通過`；案例有 `manual` 預期結果時，後面多一段「，另有 N 條待人工判讀」（N 為 `manual` 條數）。

- `passes` / `runs`：程式判定全部預期結果都達成的次數。
- `results[]`：每一次的結果。`status` 是 `passed`、`failed`（有預期結果沒達成，`failures` 逐條列出是哪一條與簡短原因）、`invalid-format`（agent 的輸出不符契約，不判定，`reason` 寫驗證錯誤）或 `agent-failed`（agent 呼叫失敗，`reason` 寫原因）。只有 `failed` 有 `failures`，只有後兩者有 `reason`。
- `output`：agent 的原始輸出。
- `manual`：`manual` 預期結果的備註；程式沒判定，要對照 `output` 自己看。

## 從新的實跑失敗加一個案例

1. **找到實跑的紀錄。** Claude Code 把每次 session 存在 `~/.claude/projects/<工作目錄編碼>/<session-id>.jsonl`，Workflow 內各 agent 的結果在 `~/.claude/projects/<工作目錄編碼>/<session-id>/subagents/workflows/<wf_...>/journal.jsonl`（`type` 為 `result` 的列有 `agentId` 與 `result`；`type` 為 `started` 的列有同一個 `agentId` 與 `label`，用 `label` 找到是哪一輪的哪個 agent）。

2. **取出輸入**（以下 `$SESSION`、`$JOURNAL` 是上面兩個檔案）。session 可能先跑過別的 Workflow（例如 `legwork-replay`），也可能有好幾次 `legwork-plan`（修正假設、續跑各一次），所以先列出每次 `legwork-plan` 呼叫與它的 `runId`（`wf_...`，就是 `$JOURNAL` 所在資料夾的名稱），挑出與 `$JOURNAL` 同一次的那一筆：

   ```bash
   # 每次 legwork-plan 呼叫的 tool_use id 與 runId
   jq -rs '
     (map(select(.type=="user" and (.toolUseResult | objects | .runId))
          | {key: .message.content[0].tool_use_id, value: .toolUseResult.runId}) | from_entries) as $run
     | .[] | select(.type=="assistant") | .message.content[]?
     | select(.type=="tool_use" and .name=="Workflow" and .input.name=="legwork-plan")
     | "\(.id)\t\($run[.id])"' "$SESSION"

   # 需求清單與 now：上一步挑出的那次呼叫（$TOOL_USE_ID）的 args。
   # 只適用不是修正假設（args 沒有 revise）的執行，含沒跑完的；修正假設的執行見下方說明
   jq -c --arg id "$TOOL_USE_ID" 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use" and .id==$id) | .input.args.requirements' "$SESSION"
   jq -r --arg id "$TOOL_USE_ID" 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use" and .id==$id) | .input.args.now' "$SESSION"

   # 列出每個 agent 的 label，找出要的那一個
   jq -r 'select(.type=="started") | "\(.agentId)\t\(.label)"' "$JOURNAL"

   # 審核案例的 research：研究員那一輪的結果（也可以取審核員的輸出，當作「當時的壞輸出」）
   jq -c 'select(.type=="result" and .agentId=="<agentId>") | .result' "$JOURNAL"

   # 統整案例的 items：規劃結果裡通過的項目；plan-result.json 在資料 repo 該趟旅行的資料夾，由 save-plan-result.mjs 寫入
   jq -c '[.items[] | select(.status=="passed")]' plan-result.json
   ```

   **修正假設的執行**：引擎會把更正需求附加進需求清單，審核與統整看到的是附加後的清單，不是 `args.requirements`（`src/engine/plan.ts`、`src/engine/revise.ts`）。這份實際清單在該趟旅行資料夾的 `plan-result.json` 的 `requirements`（與 `requirements.json` 相同），`jq -c .requirements plan-result.json` 取出；session 紀錄裡 Workflow 的 tool_result 只有摘要，不含結果。判斷方式：該次呼叫的 `args` 有 `revise` 欄位就是修正假設。

   統整案例的 `now` 就是同一次 `legwork-plan` 呼叫的 `args.now`（上面第三段），統整員看到的「今天」要與當時一致。

   審核案例有依賴項目時，每個依賴項目也要取它「通過審核」那一輪的 `research`，放進 `dependencies`。

3. **寫案例檔**，放到 `evals/replay/cases/<案例 id>.json`（用 `npx biome check --write evals` 排版）。`expectations` 寫成「這次的失敗不再發生」：例如審核員當時沒挑出已歇業的景點，就用 `mentions` 要求 `fixes` 提到那個景點。優先用程式能判的種類，必須靠人讀的才用 `manual`。

4. **確認案例分辨得出問題**：把當時的壞輸出（審核員或統整員的原始輸出）存成 `fixtures/replay/<名稱>.json`，在 `src/replay/case-files.test.ts` 加一個測試，用 `judgeRun` 判定它，斷言預期結果**不符**（見 `sights-closed-rain-backup` 的測試）。壞輸出判不出不符的案例，無法保護任何東西。

5. **去識別化**：實跑資料要用虛構的旅行（例如沙箱的假行程），commit 前檢查案例與 fixture 裡沒有電子郵件、真實電話與個人資料（理賠電話等只留 `+886-2-0000-0000` 這類假號碼）。

6. **把新案例與它的估算費用加進上面「現有案例與估算費用」的表**：審核案例沿用約 US$1–2 的量測，統整案例還沒量過就寫「未量測」；有實跑過就改成實測值。

7. 執行 `npm test`，案例合格才能 commit。需要實跑確認時，依「費用與沙箱規則」先取得擁有者同意。

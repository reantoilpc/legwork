# 實測 1a：skill 能否啟動 Workflow、能否以名稱執行預存 Workflow

- 票：#3（父 spec #1）
- 日期：2026-11-30
- 環境：Claude Code 2.1.332、Team 方案、Linux（WSL2）
- 探針：
  - `.claude/workflows/legwork-probe.js`：預存的具名 Workflow，派 1 個 agent 回傳 `LEGWORK_PROBE_OK`。
  - `.claude/skills/legwork-probe/SKILL.md`：指示 Claude 用內嵌腳本呼叫 Workflow。

## 結論

1. **skill 的指示能啟動 Workflow**。使用者輸入 `/legwork-probe`，或用自然語言「跑 legwork 探針」讓 Claude 自己判斷要用這個 skill，兩種方式都成功啟動了 Workflow。
2. **放在 repo `.claude/workflows/` 的具名 Workflow 能以名稱執行**。呼叫方式是 `Workflow({name: "legwork-probe"})`，`args` 也有正確傳進腳本。
3. **新增的 skill 和 Workflow 要開新的工作階段才會被載入**。工作階段開著的時候才新增檔案，會出現 `Workflow "legwork-probe" not found` 和 `Unknown skill`；用 `scriptPath` 指定路徑則可以馬上執行。
4. **在預設權限模式下，每次執行 Workflow 都要審閱**，不論是內嵌腳本還是預存的具名 Workflow。沒有 allow 規則時，非互動模式會直接拒絕，錯誤是 `Review dynamic workflow before running`。
5. **allow 規則可以免除審閱，也可以限定只放行某個名稱**。設了 `Workflow(legwork-probe)` 之後，`legwork-probe` 不需要審閱就能執行；改成其他名稱的規則就不會放行它。全面放行用 `Workflow`。

因為 skill 能啟動 Workflow，所以**不需要**改用「由使用者輸入具名指令」這類替代觸發方式。

## 對引擎觸發方式的建議

- 引擎 skill 用名稱呼叫預存的 Workflow（例如 `legwork-plan`），不要把腳本內嵌在 skill 裡。這樣腳本可以單獨測試，#13 打包成具名 Workflow 時也不必改 skill。
- setup（#44～#47）要在私有資料 repo 的 `.claude/settings.json` 寫入只放行 Legwork Workflow 的規則，例如 `Workflow(legwork-plan)`。不要寫全面放行的 `Workflow`，以免連其他 Workflow 一起放行。
- 少了這條規則，在互動模式下每次都會要求審閱；無人值守時（#4、#5）會直接被拒絕。#4、#5 的實測要用同一條規則再驗證一次。
- plugin 更新、加入新的 Workflow 或 skill 之後，要提醒使用者開新的工作階段。

## 實測明細

每一列都是一個全新的工作階段（`claude -p`）；只有第 1～3 列是在原本已經開著的互動工作階段中進行。

| #   | 觸發方式                                                  | 權限模式 | allow 規則                  | 結果                                              |
| --- | --------------------------------------------------------- | -------- | --------------------------- | ------------------------------------------------- |
| 1   | 用名稱執行（工作階段中途才新增檔案）                      | auto     | 無                          | ❌ `Workflow "legwork-probe" not found`           |
| 2   | 用 Skill 呼叫（工作階段中途才新增檔案）                   | auto     | 無                          | ❌ `Unknown skill`                                |
| 3   | 用 `scriptPath` 指定路徑                                  | auto     | 無                          | ✅                                                |
| 4   | `/legwork-probe`                                          | auto     | 無                          | ✅                                                |
| 5   | 「跑 legwork 探針」：Claude 先呼叫 Skill，再呼叫 Workflow | auto     | 無                          | ✅                                                |
| 6   | 用名稱執行                                                | auto     | 無                          | ✅                                                |
| 7   | 「跑 legwork 探針」                                       | default  | 無                          | ❌ 被拒：`Review dynamic workflow before running` |
| 8   | 用名稱執行                                                | default  | 無                          | ❌ 被拒，錯誤同上                                 |
| 9   | 用名稱執行                                                | default  | `Workflow`                  | ✅                                                |
| 10  | 「跑 legwork 探針」                                       | default  | `Workflow`                  | ✅                                                |
| 11  | 用名稱執行                                                | default  | `Workflow(legwork-probe)`   | ✅                                                |
| 12  | 用名稱執行                                                | default  | `Workflow(some-other-name)` | ❌ 被拒                                           |

每次成功時，Workflow 的 journal 都記錄了 agent 回傳的 `LEGWORK_PROBE_OK`，可以確認 Workflow 是真的有執行，不是模型自己編出的結果。

## 尚未驗證

- **互動模式下的審閱畫面**：會不會跳出確認畫面，以及按下允許後同一個工作階段或下次是否記住，這次沒有觀察到。
  - 原因：第 1～6 列使用者的設定是 `auto` 模式，會自動放行；第 7～12 列是非互動模式，無法顯示確認畫面。
  - 補測方式：在互動工作階段用 `/permissions` 暫時移除 auto 模式，執行兩次 `/legwork-probe`，記錄每次有沒有跳出審閱畫面。
- **plugin 內附的 Workflow 能否以名稱執行**：這次只測了 repo 的 `.claude/workflows/`。留給 #13 驗證。

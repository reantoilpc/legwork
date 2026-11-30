# 實測 1a：skill 能否啟動 Workflow、能否以名稱執行預存 Workflow

- 票：#3（父 spec #1；「1a」是 spec 裡的實測編號）
- 日期：2026-11-30
- 環境：Claude Code 2.1.332、Claude Team 方案、Linux（WSL2）
- 探針（#4、#5 的實測可以沿用）：
  - `.claude/workflows/legwork-probe.js`：預存的具名 Workflow，派 1 個 agent 回傳 `LEGWORK_PROBE_OK`。
  - `.claude/skills/legwork-probe/SKILL.md`：指示 Claude 用內嵌腳本呼叫 Workflow。腳本刻意內嵌，跟具名 Workflow 做對照，和下方「不要內嵌」的建議不衝突。

## 結論

1. **skill 的指示能啟動 Workflow**。使用者輸入 `/legwork-probe`，或用自然語言「跑 legwork 探針」讓 Claude 自己判斷要用這個 skill，兩種方式都成功啟動了 Workflow。
2. **放在 repo `.claude/workflows/` 的具名 Workflow 能以名稱執行**。呼叫方式是 `Workflow({name: "legwork-probe"})`，`args` 也有正確傳進腳本。
3. **新增的 skill 和 Workflow 要開新的工作階段才會被載入**。工作階段開著的時候才新增檔案，會出現 `Workflow "legwork-probe" not found` 和 `Unknown skill`；用 `scriptPath` 指定路徑則可以馬上執行。
4. **default 權限模式下，沒有 allow 規則時要審閱**：
   - 互動模式會跳出「Run a dynamic workflow?」審閱畫面，內嵌腳本和具名 Workflow 都一樣。
   - 非互動模式會直接拒絕，錯誤是 `Review dynamic workflow before running`。
   - auto 權限模式則不需要規則就會放行，不論是互動還是非互動（第 3～6 列）。
5. **只有具名 Workflow 能記住核准**：
   - 內嵌腳本的審閱畫面只有「Yes, run it／View raw script／No」三個選項。在同一個工作階段跑第二次，還是會再問一次。
   - 具名 Workflow 多了一個選項「Yes, and don't ask again for legwork-probe in <專案路徑>」。選了之後，Claude Code 會在 `.claude/settings.local.json` 寫入 `Workflow(legwork-probe)`，之後再執行就不會問。
6. **allow 規則可以限定名稱**：
   - `Workflow(legwork-probe)` 只放行這一支，寫成其他名稱就不會放行它。
   - 全面放行用 `Workflow`。

因為 skill 能啟動 Workflow，所以**不需要**改用「由使用者輸入具名指令」這類替代觸發方式。

## 對引擎觸發方式的建議

- **引擎 skill 用名稱呼叫預存的 Workflow**（例如 `legwork-plan`），不要把腳本內嵌在 skill 裡：
  - 只有具名 Workflow 能記住核准，內嵌腳本每次都要審閱。
  - 腳本可以單獨測試，#13 打包成具名 Workflow 時也不必改 skill。
- **setup（#44～#47）預先寫好權限規則**：在私有資料 repo 的 `.claude/settings.json` 寫入 `Workflow(legwork-plan)`。
  - 不要寫全面放行的 `Workflow`，以免連其他 Workflow 一起放行。
  - 互動模式下，就算沒有這條規則，使用者第一次選「don't ask again」也能補上。但無人值守時（#4、#5）沒有人能按：在 default 模式下會直接被拒絕，所以一定要預先寫好；在 auto 模式下雖然會放行，但等於所有 Workflow 都不經審閱，不能拿來代替這條規則。#4、#5 的實測要用同一條規則再驗證一次。
- **提醒開新工作階段**：plugin 更新、加入新的 Workflow 或 skill 之後，要提醒使用者開新的工作階段。

## 實測明細

| #   | 觸發方式                                                  | 模式            | allow 規則                  | 結果                                                                  |
| --- | --------------------------------------------------------- | --------------- | --------------------------- | --------------------------------------------------------------------- |
| 1   | 用名稱執行（工作階段中途才新增檔案）                      | 互動，auto      | 無                          | ❌ `Workflow "legwork-probe" not found`                               |
| 2   | 用 Skill 呼叫（工作階段中途才新增檔案）                   | 互動，auto      | 無                          | ❌ `Unknown skill`                                                    |
| 3   | 用 `scriptPath` 指定路徑                                  | 互動，auto      | 無                          | ✅                                                                    |
| 4   | `/legwork-probe`                                          | 非互動，auto    | 無                          | ✅                                                                    |
| 5   | 「跑 legwork 探針」：Claude 先呼叫 Skill，再呼叫 Workflow | 非互動，auto    | 無                          | ✅                                                                    |
| 6   | 用名稱執行                                                | 非互動，auto    | 無                          | ✅                                                                    |
| 7   | 「跑 legwork 探針」                                       | 非互動，default | 無                          | ❌ 被拒：`Review dynamic workflow before running`                     |
| 8   | 用名稱執行                                                | 非互動，default | 無                          | ❌ 被拒，錯誤同上                                                     |
| 9   | 用名稱執行                                                | 非互動，default | `Workflow`                  | ✅                                                                    |
| 10  | 「跑 legwork 探針」                                       | 非互動，default | `Workflow`                  | ✅                                                                    |
| 11  | 用名稱執行                                                | 非互動，default | `Workflow(legwork-probe)`   | ✅                                                                    |
| 12  | 用名稱執行                                                | 非互動，default | `Workflow(some-other-name)` | ❌ 被拒；模型讀了腳本後重試一次，同樣被拒                             |
| 13  | `/legwork-probe`                                          | 互動，default   | 無                          | 跳出審閱畫面（3 個選項）→ 選 Yes → ✅                                 |
| 14  | `/legwork-probe`（與 13 同一個工作階段）                  | 互動，default   | 無                          | 又跳出審閱畫面，代表不會記住 → 選 No                                  |
| 15  | 用名稱執行（與 13 同一個工作階段）                        | 互動，default   | 無                          | 跳出審閱畫面（多了「don't ask again」）→ 選它 → ✅，並寫入 allow 規則 |
| 16  | 用名稱執行（與 13 同一個工作階段）                        | 互動，default   | `Workflow(legwork-probe)`   | ✅ 沒有再問                                                           |

說明：

- 「auto」是實測者本機的預設權限模式，「default」是用 `--permission-mode default` 指定。
- 第 4～12 列各是一個全新的 `claude -p` 工作階段，allow 規則用 `--allowedTools` 傳入。
- 第 13～16 列在 tmux 裡用 `claude --permission-mode default` 開互動工作階段，擷取畫面後操作。測完已刪除第 15 列寫入的規則。

**證據位置**：都在實測者本機，不放進公開 repo。

- 每個成功的工作階段，`~/.claude/projects/<專案>/<session>.jsonl` 都記錄了實際的 Skill／Workflow 呼叫。
- 每次執行的 `subagents/workflows/<runId>/journal.jsonl` 都記錄了 agent 回傳的 `LEGWORK_PROBE_OK`。

可以確認 Workflow 真的有執行，不是模型自己編出的結果。

## 尚未驗證

- **plugin 內附的 Workflow 能否以名稱執行，以及「don't ask again」會不會記住**：這次只測了 repo 的 `.claude/workflows/`，留給 #13 驗證。

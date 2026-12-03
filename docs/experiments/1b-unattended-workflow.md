# 實測 1b：本機無人值守能否執行預存 Workflow

- 票：#4（父 spec #1；「1b」是 spec 裡的實測編號）
- 日期：2026-12-02
- 環境：Claude Code 2.1.334、Claude Team 方案、Linux（WSL2，systemd 使用者服務可用）
- 探針：沿用 #3 的 `.claude/workflows/legwork-probe.js`，另外加上打包好的 `legwork-plan.js`。兩支都複製到一個暫存 git repo，模擬使用者的私有資料 repo。

## 結論

1. **本機無人值守可以用名稱執行預存的 Workflow**，不會卡在權限確認。條件有兩個：
   - repo 的 `.claude/settings.json` 預先寫好 allow 規則，例如 `Workflow(legwork-plan)`。
   - **這個資料夾已經被信任過**。
     符合這兩個條件時，沒有終端機（`setsid`、stdin 接 `/dev/null`）的 `claude -p` 能跑完；由 systemd 計時器觸發、執行環境幾乎是空的，也同樣能跑完（第 2、3 列）。
2. **資料夾沒被信任時，repo 的 allow 規則會被整份忽略**。stderr 會出現 `Ignoring 2 permissions.allow entries from .claude/settings.json: this workspace has not been trusted`，接著 Workflow 被拒，錯誤是 `Review dynamic workflow before running`（第 1 列）。
   - 補充：#3 的實測沒遇到這個問題，因為當時的 repo 早就被信任過，而且部分情境的規則是用 `--allowedTools` 傳入的。
3. **信任的方式**：在該資料夾用互動模式開一次 Claude Code，在「Quick safety check」畫面選「Yes, I trust this folder」。畫面會列出 settings.json 預先放行的工具，例如 `Workflow(legwork-probe) and Workflow(legwork-plan)`。信任紀錄存在使用者家目錄的 `~/.claude.json`，以資料夾路徑為單位，不在 repo 裡。
4. **規則限定名稱一樣有效**：只寫 `Workflow(some-other-name)` 時，`legwork-probe` 會被拒（第 5 列）。
5. **真正的引擎也能用名稱執行**：用名稱呼叫 `legwork-plan` 並故意傳不合格的 args，引擎會在派出任何 agent 前列出所有問題，然後停下（第 4 列）。這代表打包產物在無人值守下確實有載入並執行，而且這次測試沒有用到任何 agent 額度。

## 對後續票的建議

- **setup（#44～#47）**：建立資料 repo 時，除了在 `.claude/settings.json` 寫入 `Workflow(legwork-plan)`，還要引導使用者在**本機的資料 repo 路徑**上用互動模式開一次 Claude Code 並選擇信任。沒有這一步，本機排程的出發前複查會被拒。
  - 換電腦或把 repo clone 到新路徑時要重新信任，因為信任是以路徑為單位。
  - 不建議由程式直接改 `~/.claude.json` 代替信任：那是使用者的全域設定，而且信任畫面會讓使用者看到預先放行的內容。
- **出發前複查本機路線（#38）**：WSL 用 systemd 使用者計時器觸發 `claude -p` 可行。
  - 指令要寫 `claude` 的絕對路徑，因為計時器的環境沒有使用者的 PATH。
  - 指令要帶 `--permission-mode default`，不要依賴使用者平常的權限模式。
  - 錯過時開機補跑（`Persistent=true`）與 Mac 的 launchd 這次沒有測，留給 #38。
- **偵測失敗**：被拒時 `claude -p` 的 exit code 仍然是 0，錯誤只出現在回覆文字與 `--output-format json` 結果的 `permission_denials` 裡。排程腳本要檢查 `permission_denials` 是否為空，不能只看 exit code。

## #14 沙箱實跑補充（同日）

在本機暫存資料 repo 用 `claude -p --resume` 逐輪跑引擎 skill，又發現兩件事：

- **研究員需要網路權限**：
  - 只放行 `Workflow(legwork-plan)` 時，Workflow 派出的研究員一用 WebSearch、WebFetch 就被拒。研究員無法跳出權限確認，結果每個主張都沒有來源，審核 3 輪都不通過。
  - 資料 repo 的 `permissions.allow` 要同時放行 `WebSearch` 與 `WebFetch`。setup 要預先寫好；引擎 skill 開始前也會檢查。
- **`claude -p` 預設只等背景工作 10 分鐘**：
  - Workflow 在工作階段中是背景工作。超過 10 分鐘，`claude -p` 會印出 `Background tasks still running 10m after the last turn ... stopping them` 並把它停掉。
  - 實際上網研究的規劃很容易超過 10 分鐘，所以無人值守執行要設 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`。出發前複查的排程（#38）也一樣。

## 實測明細

| #   | 觸發方式                                                   | 資料夾信任 | allow 規則（repo settings.json）                    | 結果                                                                                 |
| --- | ---------------------------------------------------------- | ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | `setsid -w claude -p`，stdin 接 `/dev/null`                | 未信任     | `Workflow(legwork-probe)`、`Workflow(legwork-plan)` | ❌ 規則被忽略；`Review dynamic workflow before running`                              |
| 2   | 同上                                                       | 已信任     | 同上                                                | ✅ 回傳 `LEGWORK_PROBE_OK` 與 args `unattended-B`；`permission_denials` 為空         |
| 3   | `systemd-run --user --on-active=5s` 計時器觸發 `claude -p` | 已信任     | 同上                                                | ✅ 回傳 `LEGWORK_PROBE_OK` 與 args `unattended-C-systemd`；`permission_denials` 為空 |
| 4   | 同第 2 列，用名稱執行 `legwork-plan` 並傳不合格的 args     | 已信任     | 同上                                                | ✅ Workflow 有執行，在派出 agent 前列出 9 個輸入問題後停下                           |
| 5   | 同第 2 列                                                  | 已信任     | 只有 `Workflow(some-other-name)`                    | ❌ 被拒，錯誤同第 1 列                                                               |

說明：

- 每一列都是全新的 `claude -p` 工作階段，都帶 `--permission-mode default --output-format json`，都沒有用 `--allowedTools`。
- 第 1 列之後，在 tmux 裡用互動模式開了一次 `claude --permission-mode default`，在信任畫面選擇信任，然後關閉。

**證據位置**：在實測者本機，不放進公開 repo。每次執行的 `--output-format json` 結果，以及 `~/.claude/projects/<暫存 repo>/<session>.jsonl` 與 `subagents/workflows/<runId>/journal.jsonl`。

## 尚未驗證

- 錯過排程時開機補跑，以及 Mac launchd：留給 #38。
- 雲端工作階段與雲端排程：#5。

## 無人值守寫入規劃結果（#72，2026-12-03）

規劃結果的 JSON 很大（ready 時約 6 萬 token）。#14 沙箱實跑時，skill 想用 `jq` 加輸出重導向寫檔，需要另外核准，無人值守時會卡住。#72 改用 skill 目錄內的寫檔腳本 `node .claude/skills/legwork/scripts/save-plan-result.mjs <Workflow 背景任務輸出檔> <旅行資料夾>`。

實測做法：

- 本機暫存資料 repo，已信任資料夾，`.claude/settings.json` 只放行 `Bash(node .claude/skills/legwork/scripts/save-plan-result.mjs:*)` 這一條。
- 結果檔：拿 #14 第二次實跑的 ready 結果，補上當時的需求清單，模擬新版 Workflow 的輸出，所以沒有重跑規劃、也沒有派 agent。
- 用 `claude -p`、權限模式 default，請 skill 把結果寫進 `trips/2027-03-tokyo/`。

| 次  | 版本                                            | 結果                                                                                                                                    |
| --- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 第一版腳本與 SKILL.md                           | 三個檔案寫入成功，內容與原始結果一致；但模型第一次在寫檔指令後面接了 `; echo ...; ls ...`，不符合放行規則而被擋一次，改成單獨執行才成功 |
| 2   | 全有或全無寫入、SKILL.md 寫明「指令要單獨執行」 | 寫檔指令第一次就單獨執行並成功，三個檔案與原始結果一致，沒有殘留暫存檔；只有寫檔前想用 `ls` 查看資料夾被擋（只放行這一條規則，屬預期）  |

結論：

- 資料 repo 只要放行這一條規則，無人值守時就能寫入規劃結果，不需要放行任意 Bash，也不靠模型手抄。
- skill 執行 git commit 仍需要另外放行 `Bash(git add:*)`、`Bash(git commit:*)`，由 setup（#44～#47）一起寫入。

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

| 指令                | 用途                                          |
| ------------------- | --------------------------------------------- |
| `npm test`          | 以 Vitest 執行所有測試                        |
| `npm run lint`      | 以 Biome 檢查 lint 與格式                     |
| `npm run format`    | 以 Biome 自動修正格式與可自動修正的 lint 問題 |
| `npm run typecheck` | 以 TypeScript（strict）做型別檢查             |

## 持續整合

`.github/workflows/ci.yml` 會在 pull request 與 push 到 main 時依序執行 lint、型別檢查與測試，結果顯示在 PR 的檢查欄位。

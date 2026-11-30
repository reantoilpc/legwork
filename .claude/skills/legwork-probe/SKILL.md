---
name: legwork-probe
description: Legwork #3 實測用。使用者說「跑 legwork 探針」或輸入 /legwork-probe 時使用，驗證 skill 指示能否讓 Claude 呼叫 Workflow。
---

立刻呼叫 Workflow 工具，用下面這段內嵌腳本（`script` 參數），`args` 傳 `"from-skill"`。不要先寫檔，也不要改用其他工具代替。

```js
export const meta = {
  name: 'legwork-probe-inline',
  description: '#3 實測用：由 skill 指示啟動的內嵌 Workflow',
  phases: [{ title: 'Probe' }],
}

phase('Probe')
const reply = await agent('只回傳這段文字，不要加任何其他內容：LEGWORK_PROBE_OK', {
  label: 'probe',
  effort: 'low',
})
return { reply, args: args ?? null }
```

Workflow 結束後，把回傳的 `reply` 與 `args` 原樣告訴使用者。

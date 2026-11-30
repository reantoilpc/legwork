export const meta = {
  name: 'legwork-probe',
  description: '#3 實測用：派 1 個 agent 回傳固定文字',
  whenToUse: '只在驗證 Workflow 觸發方式時使用',
  phases: [{ title: 'Probe' }],
}

phase('Probe')
const reply = await agent('只回傳這段文字，不要加任何其他內容：LEGWORK_PROBE_OK', {
  label: 'probe',
  effort: 'low',
})
return { reply, args: args ?? null }

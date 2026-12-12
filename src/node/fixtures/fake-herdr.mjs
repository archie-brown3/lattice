#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
if (process.env.FAKE_HERDR_LOG) appendFileSync(process.env.FAKE_HERDR_LOG, JSON.stringify(args) + '\n')
const [group, action, name, prompt] = args
const reply = result => console.log(JSON.stringify({ result }))
const pane_id = 'w9:p91'
if (group === 'tab' && action === 'create') reply({ root_pane: { pane_id } })
else if (group === 'agent' && action === 'start') reply({ agent: { name, pane_id, agent_status: 'idle' } })
else if (group === 'agent' && action === 'read') console.log('fixture output')
else if (group === 'agent' && action === 'prompt') {
  const file = JSON.parse(prompt.match(/follow (".*?instructions.md")/)[1])
  const scenario = process.env.FAKE_HERDR_STATE ?? 'done'
  if (scenario === 'hang') await new Promise(resolve => setTimeout(resolve, 30000))
  if (scenario === 'done') writeFileSync(path.join(path.dirname(file), 'result.json'),
    process.env.FAKE_RESULT ?? JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
  reply({ agent: { name, pane_id, agent_session: { kind: 'id', value: 'fixture-id' }, agent_status: scenario } })
} else if (group === 'pane' && action === 'close' && name === pane_id) reply({ type: 'ok' })
else process.exit(1)

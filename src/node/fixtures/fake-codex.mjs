#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (process.env.FAKE_ARGV) writeFileSync(process.env.FAKE_ARGV, JSON.stringify(args))
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk
const file = prompt.match(/write a JSON file to (.+result\.json) shaped/)?.[1]
const line = e => console.log(JSON.stringify(e))
line({ type: 'thread.started', thread_id: 'thread-1' })
if (file) writeFileSync(file, JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
line({ type: 'item.completed', item: { type: 'agent_message', text: 'Completed the task.' } })
line({ type: 'turn.completed' })

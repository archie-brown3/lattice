#!/usr/bin/env node
// fake-agy.mjs for whole-run tests: writes result.json from the prepended instructions in `-p`.
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const prompt = argv[argv.indexOf('-p') + 1] ?? ''
const target = prompt.match(/write a JSON file to (\S+result\.json)/)?.[1]
if (target) writeFileSync(target, process.env.FAKE_RESULT ?? JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
await import('./fake-agy.mjs')

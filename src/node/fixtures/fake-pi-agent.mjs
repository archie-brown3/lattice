#!/usr/bin/env node
// fake-pi.mjs for whole-run tests: writes result.json from the --append-system-prompt file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const i = argv.indexOf('--append-system-prompt')
const inst = i !== -1 && existsSync(argv[i + 1]) ? readFileSync(argv[i + 1], 'utf8') : ''
const target = inst.match(/write a JSON file to (\S+result\.json)/)?.[1]
if (target) writeFileSync(target, process.env.FAKE_RESULT ?? JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
await import('./fake-pi.mjs')

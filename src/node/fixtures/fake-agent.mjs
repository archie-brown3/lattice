#!/usr/bin/env node
// fake-claude.mjs for whole-run tests: it also does what a real agent is told to do, which is to
// write result.json where the instructions say. $FAKE_RESULT is the JSON it writes
// (default: done, with outputs { done: true }).
import { readFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const file = argv[argv.indexOf('--append-system-prompt-file') + 1]
const target = readFileSync(file, 'utf8').match(/write a JSON file to (\S+result\.json)/)?.[1]
if (process.env.FAKE_TOUCH) writeFileSync(process.env.FAKE_TOUCH, 'mutated\n')
if (target) writeFileSync(target, process.env.FAKE_RESULT ?? JSON.stringify({ status: 'done', summary: 'ok', outputs: { done: true } }))
await import('./fake-claude.mjs')

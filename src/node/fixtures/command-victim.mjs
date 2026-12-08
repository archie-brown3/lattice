#!/usr/bin/env node
// Runs one long command through the real executor, so a test can kill this process and check that the command's
// whole process group dies with it. Writes the backgrounded sleep's pid to argv[2] once it exists.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRun } from '../run-folder.ts'
import { createExecutor } from '../executor.ts'

const repo = mkdtempSync(path.join(tmpdir(), 'lattice-victim-'))
mkdirSync(path.join(repo, '.lattice', 'roles'), { recursive: true })
const routine = { name: 'victim', trigger: { kind: 'manual' }, blocks: [] }
const run = createRun(path.join(repo, '.lattice', 'runs'), routine)
const unused = async () => { throw new Error('unused') }
const exec = createExecutor({ repo, run, routine, host: { start: unused, resume: unused }, judgeUsd: 0.25, ask: async () => false })

process.stdout.write('ready\n')
// `$!` is the backgrounded sleep: a grandchild, in the shell's own process group.
await exec.command(`sleep 30 & echo $! > ${JSON.stringify(process.argv[2])}; wait`, undefined, { at: 'nap', label: 'nap' })

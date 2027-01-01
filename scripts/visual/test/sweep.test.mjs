import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { capture } from '../capture.mjs'
import { channels } from '../channels.mjs'
import { expandSweep } from '../sweep.mjs'
import { read, write } from '../io.mjs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('no implicit input; missing target or empty input fails preflight', () => {
  const base = { id: 'lookup', target: 'input' }
  assert.deepEqual(
    expandSweep([base]).map((x) => x.sweep.mode),
    ['idle', 'hover', 'focus'],
  )
  assert.throws(() => expandSweep([{ ...base, sample: ' ' }]))
  assert.throws(() => expandSweep([{ id: 'unbound' }]))
})

test('independent states, nested border, placeholder, transitions, clear and duplicate rejection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-states-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = (name) => path.join(dir, name)
  const side = (color, extra = '') => ({
    url:
      'data:text/html,' +
      encodeURIComponent(`<style>
 .box{display:inline-flex;border:1px solid gray;margin:12px}
 .box:hover{border-color:${color}}
 .box:focus-within{box-shadow:0 0 0 2px ${color};transition:border-color .1s}
 input{border:none}input::placeholder{color:${color}}
 </style><div class="box"><input aria-label="Find" placeholder="Query"></div>${extra}`),
  })
  const plan = {
    reference: 'ref',
    launch: { channel: 'chrome' },
    jobs: 2,
    sides: { ref: side('red'), app: side('blue'), duplicate: side('blue', '<input>') },
    scenes: [{ id: 'panel', sweep: [{ id: 'find', target: 'input', sample: 'test' }] }],
  }
  write(file('plan.json'), plan)
  assert.equal(await capture(file('plan.json'), file('run')), 2)
  const m = read(file('run/manifest.json'))
  assert.equal(m.results.filter((r) => r.status === 'blocked').length, 5)
  assert.ok(m.results.filter((r) => r.status === 'blocked').every((r) => r.side === 'duplicate'))
  assert.equal(channels(file('run'), file('out'), 'app'), 2)
  const lines = fs.readFileSync(file('out/signals.tsv'), 'utf8')
  assert.match(
    lines,
    /find-hover\tsweep\tfind\tframe.border\t1px solid rgb\(255, 0, 0\)\t1px solid rgb\(0, 0, 255\)/,
  )
  assert.match(lines, /find-focus\tsweep\tfind\tframe.boxShadow.*different/)
  assert.match(lines, /find-input\tsweep\tfind\tplaceholder.shown\tfalse\tfalse/)
  assert.match(lines, /find-clear\tsweep\tfind\tplaceholder.shown\ttrue\ttrue/)
  const tool = fileURLToPath(new URL('../../audit.py', import.meta.url))
  const result = spawnSync(
    'python3',
    [tool, '--run', file('run'), '--out', file('audit'), '--side', 'app', '--brief'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 2, result.stderr)
  const list = fs.readFileSync(file('audit/state-coverage.tsv'), 'utf8')
  assert.match(list, /clear,focus,hover,idle,input/)
  assert.match(list, /keyboard,press/)
  assert.ok(result.stdout.length < 600)
})

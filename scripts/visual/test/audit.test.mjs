import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import fs from 'node:fs'
import { read, write } from '../io.mjs'

const audit = fileURLToPath(new URL('../../audit.py', import.meta.url))
test('compact audit executes original gates and fails closed on omissions and tampering', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-ui-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (p) => path.join(dir, p)
  const run = (...args) => spawnSync('python3', [audit, ...args], { cwd: dir, encoding: 'utf8' })
  const side = (color) => ({
    url:
      'data:text/html,' + encodeURIComponent('<button style="color:' + color + '">Apply</button>'),
  })
  write(f('plan.json'), {
    reference: 'ref',
    launch: { channel: 'chrome' },
    sides: { ref: side('red'), app: side('blue') },
    scenes: [{ id: 'panel', bind: { apply: 'button' }, required: ['apply'] }],
  })
  const expected = {
    scene: 'panel',
    state: 'default',
    reference: { apply: 1 },
    implementation: { apply: 1 },
  }
  write(f('expected.json'), [expected, { ...expected, state: 'missing' }])
  fs.writeFileSync(f('a.html'), '<button>Apply</button>')
  fs.writeFileSync(f('b.tsx'), 'const A=()=> <button>Apply</button>')
  write(f('source.json'), { html: ['a.html'], react: ['b.tsx'] })
  const args = ['--side', 'app', '--full', '--expected', 'expected.json', '--out', 'one']
  const result = run('--plan', 'plan.json', '--source', 'source.json', ...args)
  assert.equal(result.status, 2, result.stderr)
  const summary = JSON.parse(result.stdout)
  assert.equal(summary.codes.fidelity, 2)
  assert.equal(summary.codes.structure, 0)
  assert.equal(summary.codes.visual, 2)
  assert.equal(summary.codes.syntax, 0)
  assert.equal(summary.codes.evidence, 2)
  assert.ok(summary.counts.gap)
  assert.equal(summary.errors.length, 0)
  assert.ok(result.stdout.length < 2000)
  const details = run('--show', 'one', '--property', 'color', '--limit', '1')
  assert.match(details.stdout, /rgb\(255, 0, 0\)/)
  assert.match(details.stdout, /rgb\(0, 0, 255\)/)
  assert.match(run('--show', 'one', '--kind', 'gap').stdout, /unplanned-state/)
  assert.equal(run('--show', 'one', '--limit', '10000').status, 3)
  assert.equal(run('--run', 'one/run', '--side', 'app', '--full', '--out', 'no-scope').status, 3)
  const raw = read(f('one/run/manifest.json')).results[0]
  fs.appendFileSync(f('one/run/' + raw.png), 'broken')
  const bad = run('--run', 'one/run', '--side', 'app', '--out', 'two')
  assert.equal(bad.status, 3)
  assert.ok(read(f('two/errors.json')).errors.includes('channels'))
})

test('automatic source tracing, missing and changed contracts and three-way evidence', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-diagnosis-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (name) => path.join(dir, name)
  const run = (...args) => spawnSync('python3', [audit, ...args], { cwd: dir, encoding: 'utf8' })
  const side = (color) => ({
    url:
      'data:text/html,' +
      encodeURIComponent(
        '<main class="pane"><button style="color:' + color + '">Open</button></main>',
      ),
  })
  write(f('plan.json'), {
    reference: 'ref',
    launch: { channel: 'chrome' },
    sides: { ref: side('red'), before: side('red'), app: side('blue') },
    scenes: [{ id: 'example', bind: { open: 'button' }, required: ['open'] }],
  })
  const config = {
    scene: 'example',
    state: 'default',
    reference: { open: 1 },
    implementation: { open: 1 },
  }
  write(f('expected.json'), [
    {
      ...config,
      checks: [
        { object: 'open', field: 'color', value: 'rgb(255, 0, 0)' },
        { object: 'open', field: 'width', value: '0' },
        { object: 'unseen', field: 'rect' },
      ],
    },
  ])
  fs.writeFileSync(f('example.html'), '<main class="pane"><button>Open</button></main>')
  fs.writeFileSync(f('app.tsx'), 'const A=()=> <main className="pane"><button>Open</button></main>')
  fs.writeFileSync(f('rules.css'), '.unrelated button{color:orange}\n.pane button{color:blue}')
  write(f('src.json'), { html: ['example.html'], react: ['app.tsx', 'rules.css'] })
  const r = run(
    '--source',
    'src.json',
    '--plan',
    'plan.json',
    '--before-side',
    'before',
    '--side',
    'app',
    '--out',
    'job',
    '--full',
    '--expected',
    'expected.json',
    '--brief',
    '--gallery',
  )
  assert.equal(r.status, 2, r.stderr)
  assert.ok(r.stdout.length < 600)
  const summary = JSON.parse(r.stdout)
  assert.deepEqual(summary.checks, { different: 1, 'reference-changed': 1, missing: 1 })
  assert.equal(summary.codes.checks, 2)
  const query = run(
    '--show',
    'job',
    '--top',
    '--subject',
    'button',
    '--property',
    'color',
    '--limit',
    '1',
  )
  assert.equal(query.status, 0, query.stderr)
  const row = JSON.parse(query.stdout)
  assert.ok(row.at(-1).some((v) => v.startsWith('rules.css:2:')))
  assert.ok(!row.at(-1).some((v) => v.startsWith('rules.css:1:')))
  const item = JSON.parse(run('--show', 'job', '--item', String(row[0])).stdout)
  assert.ok(item.implementation.declarations.length)
  assert.equal(run('--show', 'job', '--item', '999999').status, 3)
  assert.ok(fs.existsSync(f('job/gallery/index.html')))
  assert.equal(fs.readdirSync(f('job/gallery')).filter((v) => v.endsWith('.png')).length, 3)
  assert.match(run('--show', 'job', '--new', '--limit', '1').stdout, /computed/)
  assert.ok(read(f('job/summary.json')).diagnosis.newEvidence.computed > 0)
  assert.equal(read(f('job/impact/summary.json')).screenChanges, 1)
  assert.equal(run('--show', 'job', '--shifts').status, 0)
  assert.equal(
    run('--run', 'job/run', '--before-side', 'app', '--side', 'app', '--out', 'invalid').status,
    3,
  )
})

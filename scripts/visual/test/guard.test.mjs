import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { read, hash, write } from '../io.mjs'
import { capture } from '../capture.mjs'
import { compare, regression, contract } from '../compare.mjs'
import { strict } from '../strict.mjs'
import { attribute } from '../attribute.mjs'
test('a moving sibling does not erase stationary evidence; blocked versions stay blocked', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'moving-fixture-'))
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  const f = (s) => path.join(d, s)
  const page = (file, shift) => {
    const html =
      '<button>Anchor</button><button style="position:absolute" id="m">Moving</button><script>let n=0;setInterval(()=>document.getElementById("m").style.left=(n++*2)+"px",10)</script><p style="margin-left:' +
      shift +
      'px">Label</p>'
    fs.writeFileSync(f(file), html)
    return { url: pathToFileURL(f(file)).href, documentHash: hash(html) }
  }
  const ref = page('ref.html', 0),
    impl = page('impl.html', 12)
  const plan = {
    launch: { channel: process.env.CHROME_CHANNEL || 'chrome' },
    reference: 'ref',
    sides: { ref, impl },
    settleTimeout: 350,
    scenes: [{ id: 'panel', bind: { copy: 'p' }, required: ['copy'] }],
  }
  write(f('p.json'), plan)
  assert.equal(await capture(f('p.json'), f('run')), 2)
  const m = contract(f('run'))
  assert.equal(m.results[0].status, 'captured')
  assert.ok(m.results[0].moving > 0)
  const raw = read(f('run/' + m.results[0].raw))
  assert.ok(raw.frames[0].rows.find((e) => e.label === 'Moving').unstable)
  assert.ok(!raw.frames[0].rows.find((e) => e.label === 'Anchor').unstable)
  assert.equal(compare(f('run'), f('out'), 'impl'), 2)
  assert.equal(attribute(f('out'), f('groups')), 2)
  assert.ok(read(f('groups/summary.json')).observations > 0)
  const decisions = [
    {
      scene: 'panel',
      state: 'default',
      id: '@copy',
      field: 'rect.0',
      kind: 'visual',
      reason: 'Shift measured',
      evidence: 'ref.html',
    },
  ]
  write(f('issue.json'), decisions)
  assert.equal(attribute(f('out'), f('labeled'), f('issue.json')), 2)
  assert.equal(read(f('labeled/summary.json')).manual, 1)
  decisions[0].id = 'absent'
  write(f('stale.json'), decisions)
  assert.throws(() => attribute(f('out'), f('invalid'), f('stale.json')), /Stale/)
  strict(f('run'), f('strict'), 'impl')
  try {
    execFileSync('python3', [
      fileURLToPath(new URL('../../check_fidelity.py', import.meta.url)),
      f('strict/reference.json'),
      f('strict/implementation.json'),
      '--plan',
      f('strict/plan.json'),
    ])
    assert.fail('strict audit must flag the mismatch')
  } catch (e) {
    assert.equal(e.status, 2)
  }
  assert.equal(await capture(f('p.json'), f('reuse'), f('run')), 2)
  assert.equal(contract(f('reuse')).results[0].reusedFrom, m.results[0].digest)
  assert.throws(() => compare(f('run'), f('out'), 'impl'), /EEXIST/)
  write(f('wrong.json'), { ...plan, scenes: [{ id: 'changed' }] })
  await assert.rejects(capture(f('wrong.json'), f('denied'), f('run')), /identical scene/)
  const q = read(f('run/manifest.json'))
  q.results.pop()
  fs.writeFileSync(f('run/manifest.json'), JSON.stringify(q))
  assert.throws(() => contract(f('run')), /Incomplete/)
})

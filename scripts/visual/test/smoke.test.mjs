import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { capture } from '../capture.mjs'
import { compare, regression, pair, pixels } from '../compare.mjs'
import { read } from '../io.mjs'
test('repeated controls cannot pair by position', () => {
  const el = { kind: 'button', scope: ['toolbar'], label: 'Save', aliases: [] }
  assert.equal(pair([el, el], [el, el])[0].status, 'ambiguous')
  assert.equal(pair([el], [])[0].status, 'reference-only')
})
test('tiny pixel differences are retained', () => {
  const im = (n) => ({ width: 1, height: 1, data: [n, 0, 0, 255] })
  assert.equal(pixels(im(1), im(2), [0, 0, 1, 1], [0, 0, 1, 1]).changed, 1)
})
test('cross-framework, shadow, states, missing evidence and regression', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (p) => path.join(dir, p)
  const url = (shift, badge, color) =>
    'data:text/html,' +
    encodeURIComponent(
      `<style>button{width:130px; height:36px;position:relative} button::after{content:'';position:absolute;right:2px;top:2px;background:red;width:${badge}px;height:4px}button:focus-visible {outline:3px solid blue}svg{position:relative;left:${shift}px}span{color:${color}}</style><button><svg width="14" height="14"><rect width="10" height="10"/></svg><span>Save</span></button><div id="holder"></div><script>holder.attachShadow({mode:"open"}).innerHTML='<button>Inside</button>'</script>`,
    )
  const plan = {
    reference: 'design',
    launch: { channel: process.env.CHROME_CHANNEL || 'chrome' },
    sides: {
      design: { url: url(0, 4, 'red') },
      old: { url: url(2, 2, 'blue') },
      new: { url: url(0, 4, 'red') },
      broken: { url: 'data:text/html,empty' },
    },
    scenes: [
      {
        id: 'sample',
        required: ['submit'],
        bind: { submit: { css: 'button', text: 'Save' } },
        states: [
          { id: 'default' },
          { id: 'focus', steps: [{ action: 'tab', target: { role: 'button', name: 'Save' } }] },
        ],
      },
    ],
  }
  fs.writeFileSync(f('p.json'), JSON.stringify(plan))
  assert.equal(await capture(f('p.json'), f('run')), 2)
  assert.equal(compare(f('run'), f('bad'), 'old'), 1)
  assert.equal(compare(f('run'), f('good'), 'new'), 0)
  assert.equal(compare(f('run'), f('blocked'), 'broken'), 2)
  const d = read(f('bad/00002.json.gz'))
  assert.ok(d.pairs.some((p) => p.id.includes('Inside')))
  for (const field of ['icons.0.rect.0', 'texts.0.font.color', 'pseudo.after.width'])
    assert.ok(
      d.rows.some((r) => r.id === '@submit' && r.field === field),
      field,
    )
  assert.equal(regression(f('bad'), f('good'), f('reg')), 0)
  assert.equal(regression(f('good'), f('bad'), f('reverse')), 1)
  assert.equal(regression(f('bad'), f('blocked'), f('blocked-reg')), 2)
  assert.ok(read(f('reg/summary.json')).resolved > 0)
  fs.appendFileSync(f('run/00002.png'), 'corrupt')
  assert.throws(() => compare(f('run'), f('tamper'), 'old'), /Changed screenshot/)
})

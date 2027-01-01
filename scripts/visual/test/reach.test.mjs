import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { capture } from '../capture.mjs'
import { read, write, hash, tsv } from '../io.mjs'
import { reach, reconcile } from '../reach.mjs'
import { channels } from '../channels.mjs'

test('no matching by ordinal after replacement, duplicate labels stay open', () => {
  const row = (id) => ({
    id,
    label: 'Delete',
    aliases: [],
    path: 'button',
    kind: 'button',
    tag: 'button',
    scope: ['main', '', '', ''],
  })
  const items = [row('a'), row('b')],
    request = [{ node: 'a', path: 'button' }]
  assert.equal(reconcile(items, [items[1], items[0]], request)[0].reason, 'ambiguous')
  assert.equal(reconcile([row('a')], [{ ...row('a'), label: 'Add' }], request)[0].reason, 'absent')
  assert.throws(() => reconcile(items, [], [{ node: 'a', path: 'a' }]))
})

test('keyboard focus style, real tab, disabled control, scroll and separate escape recovery', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-test-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const f = (n) => path.join(tmp, n)
  const side = (name, outline) => {
    const text =
      '<style>button:focus-visible{outline:' +
      outline +
      ' solid red;outline-offset:3px}</style><button>Focus</button><button disabled>Off</button><button style="position:absolute;top:1100px">Below</button><button style="position:absolute;top:150px">Blocked</button><div style="position:absolute;inset:140px 0 auto;height:70px" id="cover"></div><script>addEventListener("keydown",e=>{if(e.key==="Escape")document.getElementById("cover")?.remove()})</script>'
    fs.writeFileSync(f(name), text)
    return { url: pathToFileURL(f(name)).href, documentHash: hash(text) }
  }
  const plan = {
    reference: 'ref',
    sides: { ref: side('design.html', '2px'), app: side('app.html', '4px') },
    launch: { channel: 'chrome' },
    scenes: [
      { id: 'feed', sweep: [{ id: 'first', target: 'button:first-of-type', keyboard: true }] },
    ],
  }
  write(f('input.json'), plan)
  await capture(f('input.json'), f('original'))
  const m = read(f('original/manifest.json'))
  assert.equal(channels(f('original'), f('checks'), 'app'), 2)
  assert.match(
    fs.readFileSync(f('checks/signals.tsv'), 'utf8'),
    /first-keyboard\tsweep\tfirst\telement.outline\t2px solid.*4px solid/,
  )
  const j = m.results.find((x) => x.side === 'app' && x.state === 'default')
  const rows = read(f('original/' + j.raw)).frames[0].rows.filter((r) => r.tag === 'button')
  tsv(f('targets.tsv'), [
    ['side', 'scene', 'node', 'kind', 'reason', 'seen', 'unseen', 'path'],
    ...rows.map((r) => [
      'app',
      'feed',
      r.id,
      'control',
      'check',
      'idle',
      'hover,press,focus,keyboard',
      r.path,
    ]),
  ])
  const adapter = (isolated) =>
    'export default {...' +
    JSON.stringify(plan) +
    ',isolated:' +
    isolated +
    ',press:true,escape:true,setup:(page,c)=>page.goto(c.config.url)}'
  fs.writeFileSync(f('denied.mjs'), adapter(false))
  await assert.rejects(
    reach(f('denied.mjs'), f('original'), f('targets.tsv'), f('denied')),
    /isolated/,
  )
  fs.writeFileSync(f('cfg.mjs'), adapter(true))
  assert.equal(await reach(f('cfg.mjs'), f('original'), f('targets.tsv'), f('result')), 2)
  const results = read(f('result/' + j.serial + '.json.gz'))
  const get = (name) => results.find((r) => r.label === name)
  assert.equal(get('Focus').evidence.keyboard.keyboard, true)
  assert.ok(get('Below').evidence.hover)
  assert.equal(get('Off').reason, 'disabled-or-inert')
  assert.ok(get('Blocked').evidence.hover.recovered)
  assert.equal(read(f('result/summary.json')).total, 4)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { align } from '../align.mjs'
import { surface, channels } from '../channels.mjs'
import { capture } from '../capture.mjs'
import { structure } from '../structure.mjs'
import { read, write } from '../io.mjs'

const row = (id, label, extra = {}) => ({
  id,
  label,
  kind: 'button',
  tag: 'button',
  rect: [0, 0, 50, 20],
  aliases: [],
  scope: ['main', '', '', ''],
  ...extra,
})
test('never assign duplicate actions by geometry, index, nearest pixel or conflicting bindings', () => {
  const items = [
    row('1', 'Edit', { aliases: ['item[0]'] }),
    row('2', 'Edit', { aliases: ['item[1]'], rect: [60, 0, 50, 20] }),
  ]
  assert.equal(align(items, structuredClone(items)).pairs.length, 0)
  const links = align(
    [row('1', 'A', { aliases: ['a', 'b'] })],
    [row('2', 'A', { aliases: ['a'] }), row('3', 'B', { aliases: ['b'] })],
  )
  assert.equal(links.pairs.length, 0)
  assert.equal(links.remaining.length, 3)
})
test('transparent row recovery, reordered rows and columns, no fabricated cells', () => {
  const cell = (parentId, header, value, kind = 'cell') =>
    row(parentId + header, value, { parentId, kind, tag: 'td', scope: ['main', header, '', ''] })
  const a = ['A', 'B', 'C'].flatMap((k) => [
    row(k, k, { tag: 'tr', kind: 'row' }),
    cell(k, 'Product', k),
    cell(k, 'Action', 'Edit', 'gridcell'),
  ])
  const b = ['B', 'A'].flatMap((k) => [
    cell('v' + k, 'Action', 'Edit'),
    cell('v' + k, 'Product', k),
  ])
  const { pairs, remaining } = align(a, b)
  assert.equal(pairs.length, 4)
  for (const { x, y } of pairs) assert.equal('v' + x.id, y.id)
  assert.equal(remaining.length + 2 * pairs.length, a.length + b.length)
  assert.equal(remaining.filter((r) => r.cause === 'virtual-owner').length, 2)
})
test('one alpha unit is a difference, overlaps are not counted twice', () => {
  const a = { width: 2, height: 1, data: Buffer.alloc(8) },
    b = { ...a, data: Buffer.from(a.data) }
  b.data[7] = 1
  const s = surface(a, b)
  assert.equal(s.changed, 1)
  assert.equal(s.region([1, 0, 1, 1]), 1)
  assert.equal(s.region([0, 0, 1, 1]), 0)
  assert.equal(s.region([-1, 0, 1, 1]), null)
})
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-split-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return (name) => path.join(dir, name)
}
test('static declaration order and shape are independent from CSS', (t) => {
  const f = workspace(t)
  fs.writeFileSync(f('a.html'), '<div><b>Ready</b></div>')
  fs.writeFileSync(f('a.tsx'), 'export const A=()=> <div><b>Ready</b></div>')
  write(f('s.json'), { html: ['a.html'], react: ['a.tsx'] })
  assert.equal(structure(f('s.json'), f('same')), 0)
  fs.writeFileSync(f('a.tsx'), 'export const A=()=> <div><i>Ready</i></div>')
  assert.equal(structure(f('s.json'), f('different')), 2)
})
test('separate gates, same appearance under path changes, visible drift and blocked scenes', async (t) => {
  const f = workspace(t)
  const html = (id, c) => ({
    url:
      'data:text/html,' +
      encodeURIComponent('<button id="' + id + '" style="color:' + c + '">Publish</button>'),
  })
  const plan = {
    reference: 'a',
    launch: { channel: 'chrome' },
    sides: {
      a: html('a', 'red'),
      b: html('b', 'red'),
      c: html('a', 'blue'),
      d: { url: 'data:text/html,empty' },
    },
    scenes: [{ id: 'canvas', required: ['button'], bind: { button: 'button' } }],
  }
  write(f('p.json'), plan)
  await capture(f('p.json'), f('run'))
  for (const [side, structure, visual] of [
    ['b', 2, 0],
    ['c', 0, 2],
    ['d', 2, 2],
  ]) {
    channels(f('run'), f(side), side)
    assert.deepEqual(read(f(side + '/codes.json')), { structure, visual })
  }
  fs.appendFileSync(f('run/00001.png'), 'x')
  assert.throws(() => channels(f('run'), f('tampered'), 'b'), /integrity/)
})

test('stable keys reject competing identities and handle inserted rows without rebinding', () => {
  const r = (v, id) => row(id, 'Remove', { aliases: ['action[key=' + v + ']'] })
  const { pairs } = align([r('a', '1'), r('b', '2')], [r('b', '3'), r('c', '4'), r('a', '5')])
  assert.deepEqual(
    pairs.map(({ x, y }) => [x.id, y.id]),
    [
      ['1', '5'],
      ['2', '3'],
    ],
  )
  assert.equal(align([r('a', '1')], [r('b', '1')]).pairs.length, 0)
})
test('visible field border, opt-in pointer sampling, cohort receipts and duplicate keys', async (t) => {
  const { resolveNodes } = await import('../resolve.mjs')
  const f = workspace(t)
  const html = (width, dup) => ({
    url:
      'data:text/html,' +
      encodeURIComponent(
        '<div id="surface" style="width:200px;height:100px"><span style="display:inline-block;border:1px solid;padding:1px"><textarea aria-label="Notes" style="border:none;width:' +
          width +
          'px"></textarea></span><button data-k="a">Edit</button><button data-k="' +
          (dup ? 'a' : 'b') +
          '">Edit</button></div>',
      ),
  })
  const plan = {
    reference: 'a',
    launch: { channel: 'chrome' },
    sides: { a: html(100), b: html(104), c: html(100, true) },
    scenes: [
      {
        id: 'profile',
        bind: { edit: { css: 'button', repeat: true, keyBy: { attr: 'data-k' } } },
        trace: {
          root: '#surface',
          targets: { item: 'textarea' },
          steps: [{ id: 'move', move: [12, 12], ms: 100 }],
        },
      },
    ],
  }
  write(f('p.json'), plan)
  assert.equal(await capture(f('p.json'), f('run')), 2)
  const m = read(f('run/manifest.json'))
  assert.equal(m.results[1].status, 'captured')
  assert.match(m.results[2].error, /Duplicate/)
  assert.equal(channels(f('run'), f('comparison'), 'b', 'visual'), 2)
  const signals = fs.readFileSync(f('comparison/signals.tsv'), 'utf8')
  assert.match(signals, /field:.*Notes.*\twidth\t104\t108\t/)
  const snap = read(f('run/' + m.results[0].raw))
  const node = snap.frames[0].rows.find((r) => r.aliases.includes('edit[key=a]'))
  const spec = {
    side: 'b',
    planHash: m.planHash,
    nodes: [
      {
        scene: 'profile',
        state: 'default',
        side: 'reference',
        node: node.id,
        digest: m.results[0].digest,
      },
    ],
  }
  write(f('subset.json'), spec)
  assert.equal(resolveNodes(f('run'), f('out'), 'b', f('subset.json')), 0)
  assert.equal(read(f('out/summary.json')).processed, 1)
  write(f('wrong.json'), { ...spec, nodes: [{ ...spec.nodes[0], digest: 'invalid' }] })
  assert.throws(() => resolveNodes(f('run'), f('bad'), 'b', f('wrong.json')), /receipt changed/)
  fs.appendFileSync(f('run/' + snap.samples[0].png), 'changed')
  assert.throws(() => channels(f('run'), f('corrupt'), 'b'), /integrity/)
})

// Compare two builds directly. Reference-only matching can miss an app-only control moving.
import path from 'node:path'
import { contract } from './compare.mjs'
import { align } from './align.mjs'
import { load, quality, surface } from './channels.mjs'
import { mkdir, unique, write, tsv } from './io.mjs'

const [dir, before, after, out] = process.argv.slice(2)
const m = contract(dir)
const key = (j) => JSON.stringify([j.scene, j.state])
function jobs(side) {
  if (!m.sides.includes(side) || side === m.reference)
    throw Error('Expected two implementation sides')
  const list = m.jobs.filter((j) => j.side === side)
  unique(list.map(key), 'state')
  if (!list.length) throw Error('Missing snapshots')
  return new Map(list.map((j) => [key(j), j]))
}
if (before === after) throw Error('Identical side')
const old = jobs(before),
  latest = jobs(after)
mkdir(out)
const summary = {
  states: 0,
  blocked: 0,
  unmatched: 0,
  drift: 0,
  movingOrHidden: 0,
  screenChanges: 0,
}
const rows = [
  [
    'scene',
    'state',
    'basis',
    'visibility',
    'label',
    'path',
    'before',
    'after',
    'delta',
    'pixelsAtNewBox',
  ],
]
const groups = new Map(),
  screens = []
for (const id of new Set([...old.keys(), ...latest.keys()])) {
  const [scene, state] = JSON.parse(id)
  summary.states++
  const [a, b] = [old.get(id), latest.get(id)].map(
    (j) => j && load(dir, { ...j, reference: m.reference }, m.results[j.serial]),
  )
  if (!a || !b || JSON.stringify(a.d.viewport) !== JSON.stringify(b.d.viewport)) {
    summary.blocked++
    screens.push({ scene, state, status: 'blocked' })
    continue
  }
  const { region, ...screen } = surface(a.img, b.img)
  screens.push({ scene, state, ...screen })
  if (screen.status !== 'equal') summary.screenChanges++
  const { pairs, remaining } = align(a.rows, b.rows)
  summary.unmatched += remaining.length
  for (const { x, y, basis } of pairs) {
    const delta = y.rect.map((v, i) => v - x.rect[i])
    if (delta.every((v) => v === 0)) continue
    const q = [quality(x, region), quality(y, region)]
    const status = q.some((v) => v !== 'visible')
      ? 'moving-or-hidden'
      : x.label !== y.label
        ? 'content'
        : 'check'
    if (status === 'moving-or-hidden') summary.movingOrHidden++
    else summary.drift++
    rows.push([scene, state, basis, status, y.label, y.path, x.rect, y.rect, delta, region(y.rect)])
    const slot = y.path
      .split(' > ')
      .at(-1)
      .replace(/#[^. ]+|\.css-[\w-]+/g, '')
    const k = JSON.stringify([status, slot, delta])
    if (!groups.has(k))
      groups.set(k, { status, slot, delta, count: 0, example: [scene, state, y.id] })
    groups.get(k).count++
  }
}
const order = { check: 0, content: 1, 'moving-or-hidden': 2 }
const ranked = [...groups.values()].sort(
  (a, b) => order[a.status] - order[b.status] || b.count - a.count,
)
tsv(path.join(out, 'geometry.tsv'), rows)
write(path.join(out, 'screens.json'), screens)
write(path.join(out, 'shifts.json'), ranked)
write(path.join(out, 'summary.json'), summary)
console.log(JSON.stringify(summary))
process.exitCode =
  summary.blocked || summary.unmatched || summary.movingOrHidden
    ? 2
    : summary.drift || summary.screenChanges
      ? 1
      : 0

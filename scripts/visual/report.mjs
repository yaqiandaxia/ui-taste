import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { contract } from './compare.mjs'
import { read, hash, safe, mkdir } from './io.mjs'

// A static, offline review aid. Treat every label and selector as untrusted text.
const encode = (o) =>
  JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
function copy(from, to, expected) {
  const data = fs.readFileSync(from)
  if (expected && hash(data) !== expected) throw Error('Image fingerprint mismatch')
  fs.writeFileSync(to, data, { flag: 'wx' })
}
function screenshot(run, dir, r, name) {
  if (!r.png) return null
  const basename = name + '.png'
  copy(path.join(run, safe(r.png)), path.join(dir, basename), r.imageHash)
  return basename
}
function rects(dir, r) {
  if (!r.raw) return new Map()
  const raw = read(path.join(dir, safe(r.raw)), r.digest)
  return new Map(raw.frames.flatMap((f) => f.rows.map((e) => [e.id, [e.rect, e.path, e.hit]])))
}
export function report(run, side, out) {
  const m = contract(run),
    base = path.join(run, 'reports', safe(side)),
    s = read(path.join(base, 'summary.json'))
  if (s.side !== side || m.planHash !== s.planHash) throw Error('Wrong capture baseline')
  const receipts = new Map(m.results.map((r) => [JSON.stringify([r.side, r.scene, r.state]), r]))
  mkdir(out)
  const index = []
  for (const [i, page] of s.scenes.entries()) {
    const d = read(path.join(base, safe(page.file)), page.digest)
    const sides = [m.reference, side].map((x) =>
      receipts.get(JSON.stringify([x, page.scene, page.state])),
    )
    const images = sides.map((r, j) => screenshot(run, out, r, i + '-' + j))
    if (page.diff) {
      copy(path.join(base, safe(page.diff)), path.join(out, i + '-diff.png'))
      images.push(i + '-diff.png')
    }
    const nodes = sides.map((r) => rects(run, r)),
      groups = new Map()
    for (const e of d.rows) {
      if (!groups.has(e.id)) groups.set(e.id, [])
      groups.get(e.id).push([e.type, e.cause, e.field, e.x, e.y])
    }
    const entries = d.pairs
      .filter((p) => groups.has(p.id) || p.unstable)
      .map((p) => ({
        id: p.id,
        reason: p.status,
        moving: p.unstable,
        boxes: p.ids.map((ids, j) => ids.map((id) => nodes[j].get(id))),
        rows: groups.get(p.id) || [],
      }))
    entries.sort((a, b) => Number(b.id.startsWith('@')) - Number(a.id.startsWith('@')))
    const title = page.scene + ' / ' + page.state
    index.push([
      title,
      page.blocked
        ? '缺证'
        : page.moving
          ? '含运动'
          : page.findings || page.pixels?.changed
            ? '有差异'
            : '相同',
      entries.length,
    ])
    fs.writeFileSync(
      path.join(out, i + '.html'),
      template('scene', {
        i,
        title,
        images,
        entries,
        warnings: [...page.errors, ...page.warnings],
        pixels: page.pixels,
        count: s.scenes.length,
      }),
    )
  }
  fs.writeFileSync(path.join(out, 'index.html'), template('index', { index, side }))
  return s.blocked || s.moving || s.ambiguous ? 2 : s.different ? 1 : 0
}
const layout = fs.readFileSync(fileURLToPath(new URL('viewer.html', import.meta.url)), 'utf8')
function template(mode, data) {
  return layout.replace('/*DATA*/', () => encode({ mode, ...data }))
}

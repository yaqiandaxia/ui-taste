// Snapshot adapter for check_fidelity.py. Each explicitly exercised state is a separate scene.
import path from 'node:path'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { contract } from './compare.mjs'
import { dependency } from './deps.mjs'
import { hash, jsonHash, safe, write, read, mkdir } from './io.mjs'
const unknown = (reason) => ({ unknown: reason })
function region(png, r) {
  if (r.unstable || r.hit === 'outside' || r.hit === 'other')
    return unknown('Motion, clipping or occlusion requires a dedicated capture')
  const [x, y, w, h] = r.rect.map((v, i) => (i < 2 ? Math.floor(v) : Math.round(v)))
  if (!w || !h || x < 0 || y < 0 || x + w > png.width || y + h > png.height)
    return unknown('Incomplete rectangle')
  const digest = createHash('sha256')
  for (let j = 0; j < h; j++) {
    const i = ((y + j) * png.width + x) * 4
    digest.update(png.data.subarray(i, i + w * 4))
  }
  return { width: w, height: h, sha256: digest.digest('hex') }
}
const encode = (x) => encodeURIComponent(x)
const scope = (r) => [r.scene, r.state].map(encode).join('~').replaceAll('/', '%2F')
const identity = (r) =>
  r.aliases.length ? '@' + r.aliases[0] : JSON.stringify([r.kind, ...r.scope, r.label])
const uid = (r) => jsonHash(identity(r))
function independent(dir, r) {
  if (r.status !== 'captured') return { screen: ['default'] }
  const raw = read(path.join(dir, safe(r.raw)), r.digest)
  const expected = { screen: ['default'] }
  for (const f of raw.frames)
    for (const row of f.rows) {
      if (expected[row.id]) throw Error('Non-unique raw ID')
      expected[row.id] = ['default']
    }
  return expected
}
export function strict(dir, out, side) {
  const m = contract(dir),
    PNG = dependency('pngjs').PNG
  if (!m.sides.includes(side) || m.reference === side) throw Error('Select one implementation')
  const jobs = m.results.filter((r) => r.side === side)
  if (!jobs.length) throw Error('No jobs')
  const ref = new Map(m.results.filter((r) => r.side === m.reference).map((r) => [scope(r), r]))
  const plan = { scenes: jobs.map(scope), reference: {}, implementation: {} }
  const selected = { reference: jobs.map((r) => ref.get(scope(r))), implementation: jobs }
  if (new Set(plan.scenes).size !== jobs.length) throw Error('Duplicate scene key')
  mkdir(out)
  for (const [name, list] of Object.entries(selected))
    for (const r of list) plan[name][scope(r)] = independent(dir, r)
  write(path.join(out, 'plan.json'), plan)
  for (const [name, list] of Object.entries(selected)) {
    const file = fs.openSync(path.join(out, name + '.json'), 'wx')
    let first = true
    const put = (k, row) => {
      fs.writeSync(file, (first ? '' : ',') + JSON.stringify(k) + ':' + JSON.stringify(row))
      first = false
    }
    fs.writeSync(file, '{')
    for (const r of list) {
      const stem = scope(r) + '/',
        receipt = path.join('receipts', r.serial + '.json')
      const evidence = [path.relative(out, path.join(dir, receipt))]
      const clipped = r.status !== 'captured'
      if (clipped) {
        const u = unknown(r.error || 'Snapshot blocked')
        put(stem + '@scene/default', {
          id: 'screen',
          states: ['default'],
          evidence,
          structure: { blocked: true },
          geometry: u,
          text: u,
          paint: u,
          icons: u,
          motion: u,
          interaction: u,
          source: u,
          pixels: u,
        })
        continue
      }
      const rec = read(path.join(dir, safe(r.raw)), r.digest)
      const bytes = fs.readFileSync(path.join(dir, safe(r.png)))
      if (hash(bytes) !== r.imageHash) throw Error('Changed screenshot')
      const png = PNG.sync.read(bytes)
      evidence.push(...[r.raw, r.png].map((f) => path.relative(out, path.join(dir, f))))
      const rows = rec.frames.flatMap((f) => f.rows),
        count = new Map()
      for (const e of rows) count.set(uid(e), (count.get(uid(e)) || 0) + 1)
      const shared = { evidence, states: ['default'] }
      put(stem + '@scene/default', {
        ...shared,
        id: 'screen',
        structure: { frames: rec.frames.length, nodes: rows.length },
        geometry: r.viewport,
        text: { hash: jsonHash(rows.map((v) => v.label)) },
        paint: { layers: rows.filter((v) => v.paint.backgroundImage !== 'none').length },
        icons: { objects: rows.filter((v) => v.icons.length).length },
        motion: { timelines: rec.frames.reduce((s, f) => s + f.animations.length, 0) },
        interaction: { events: rec.events.map((v) => v.type) },
        source: { hash: jsonHash(rec.resources.map((v) => v.sha256)) },
        pixels: { sha256: r.imageHash },
      })
      for (const row of rows) {
        const id = uid(row),
          target = count.get(id) > 1 ? name + '-' + id + '-' + row.id : id
        put(stem + target + '/default', {
          ...shared,
          id: row.id,
          structure: { tag: row.tag, role: row.kind },
          geometry: { box: row.rect, layout: row.layout },
          text: { label: row.label || '[unlabelled]', font: row.font, fragments: row.texts },
          paint: { ...row.paint, pseudo: row.pseudo },
          icons: { vectors: row.icons },
          motion: row.unstable ? unknown('Moving object') : row.motion,
          interaction: { ...row.state, expanded: row.state.expanded ?? 'unset' },
          source: { path: row.path },
          pixels: region(png, row),
        })
      }
    }
    fs.writeSync(file, '}')
    fs.closeSync(file)
  }
  console.log(
    'Snapshot inventories exported. Validate with check_fidelity.py --plan; this does not certify unplanned states.',
  )
}

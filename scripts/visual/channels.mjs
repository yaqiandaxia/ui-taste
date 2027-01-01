import fs from 'node:fs'
import path from 'node:path'
import { contract, pixels } from './compare.mjs'
import { dependency } from './deps.mjs'
import { hash, read, safe, tsv, write, mkdir, unique } from './io.mjs'
import { align } from './align.mjs'
import { annotate } from './layers.mjs'
const json = JSON.stringify
const inc = (d, k) => (d[k] = (d[k] || 0) + 1)
const same = (x, y) => json(x) === json(y)
const groups = [
  'rect',
  'relative',
  'font',
  'layout',
  'paint',
  'motion',
  'pseudo',
  'icons',
  'image',
  'state',
  'label',
  'value',
  'texts',
  'parts',
]
function image(dir, name, digest) {
  const bytes = fs.readFileSync(path.join(dir, safe(name)))
  if (!digest || hash(bytes) !== digest) throw Error('Image integrity: ' + name)
  return dependency('pngjs').PNG.sync.read(bytes)
}
export function load(dir, job, entry) {
  const receipt = read(path.join(dir, 'receipts', job.serial + '.json'))
  if (!same(receipt, entry)) throw Error('Receipt mismatch: ' + job.serial)
  if (entry.status !== 'captured') return null
  const d = read(path.join(dir, safe(entry.raw)), entry.digest)
  if (
    !entry.digest ||
    ['serial', 'scene', 'side', 'state', 'viewport', 'imageHash', 'status'].some(
      (k) => !same(entry[k], d[k]),
    ) ||
    !same(d.viewport, job.viewport)
  )
    throw Error('Invalid snapshot: ' + entry.raw)
  if (
    job.sweep &&
    (!d.sweep?.values || job.sweep.id !== d.sweep.id || job.sweep.mode !== d.sweep.mode)
  )
    throw Error('Missing sweep evidence')
  const expected =
    job.trace?.[job.side] ??
    job.trace?.[job.side === job.reference ? 'reference' : 'implementation'] ??
    job.trace
  if (
    expected?.steps &&
    !same(
      expected.steps.map((s) => s.id),
      d.samples?.map((s) => s.id),
    )
  )
    throw Error('Missing trace samples')
  const rows = annotate(
    d.frames.flatMap((f) => f.rows.map((r) => ({ ...r, style: f.styles?.[r.styleIndex] }))),
  )
  unique(
    rows.map((r) => r.id),
    'node',
  )
  return { d, rows, img: image(dir, d.png, entry.imageHash) }
}
// Each changed pixel is counted exactly once on the global surface, even
// when nested layers have overlapping footprints. Rectangles never grant identity.
export function surface(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { status: 'size', region: () => null }
  const w = a.width,
    h = a.height,
    s = w + 1,
    ii = new Float64Array(s * (h + 1))
  let max = 0
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x)
      let delta = 0
      for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(a.data[i + c] - b.data[i + c]))
      if (delta) row++
      max = Math.max(max, delta)
      ii[(y + 1) * s + x + 1] = ii[y * s + x + 1] + row
    }
  }
  const region = ([x, y, width, height]) => {
    const l = Math.floor(x),
      t = Math.floor(y),
      r = Math.ceil(x + width),
      d = Math.ceil(y + height)
    if (l < 0 || t < 0 || r > w || d > h || width <= 0 || height <= 0) return null
    return ii[d * s + r] - ii[t * s + r] - ii[d * s + l] + ii[t * s + l]
  }
  return { status: max ? 'different' : 'equal', max, total: w * h, changed: ii.at(-1), region }
}
export function quality(r, region) {
  if (r.unstable) return 'moving'
  if (r.hit !== 'self') return r.hit || 'unknown'
  if (region(r.rect) === null) return 'clipped'
  return 'visible'
}
// A diagnostic for monochrome glyphs. It never masks or modifies the RGBA gate.
function ink(img, r) {
  const [x, y, w, h] = r.rect
  if (x < 0 || y < 0 || x + w > img.width || y + h > img.height) return null
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  for (let j = Math.floor(y); j < Math.ceil(y + h); j++)
    for (let i = Math.floor(x); i < Math.ceil(x + w); i++) {
      const p = 4 * (j * img.width + i)
      if (img.data[p + 3] && Math.max(...img.data.subarray(p, p + 3)) < 128) {
        left = Math.min(left, i)
        right = Math.max(right, i)
        top = Math.min(top, j)
        bottom = Math.max(bottom, j)
      }
    }
  return Number.isFinite(left) ? [right - left + 1, bottom - top + 1] : null
}
function signals(side) {
  const m = new Map(),
    byId = new Map(side.rows.map((r) => [r.id, r]))
  const controls = new Map()
  for (const field of side.rows) {
    if (!['input', 'select', 'textarea'].includes(field.tag) || !field.label) continue
    // Project the input to its closest enclosing painted border, never to a
    // neighbouring form control. Keep both raw IDs in the inventory.
    let r = field
    const border = (e) =>
      (e.paint.boxShadow && e.paint.boxShadow !== 'none') ||
      e.paint.borderWidth?.split(' ').some((x) => parseFloat(x) > 0)
    const seen = new Set()
    while (!border(r) && r.parentId && !seen.has(r)) {
      seen.add(r)
      const p = byId.get(r.parentId)
      if (
        !p ||
        !['span', 'div', 'label'].includes(p.tag) ||
        p.rect[2] > field.rect[2] * 2 ||
        p.rect[3] > field.rect[3] * 2
      )
        break
      r = p
    }
    if (!border(r)) r = field
    const name = 'field:' + json([field.scope[0], field.label])
    if (!controls.has(r)) controls.set(r, [])
    controls.get(r).push(name)
  }
  for (const r of side.rows)
    for (const id of [...r.aliases, ...(controls.get(r) || [])]) {
      if (m.has(id)) {
        m.set(id, null)
        continue
      }
      const f = {
        ...r.font,
        ...r.paint,
        ...r.motion,
        rect: r.rect,
        width: r.rect[2],
        height: r.rect[3],
        borderBottomWidth: r.style?.['border-bottom-width'],
        borderBottomColor: r.style?.['border-bottom-color'],
      }
      const area = ink(side.img, r)
      if (area) {
        f.inkWidth = area[0]
        f.inkHeight = area[1]
      }
      m.set(id, { r, f })
    }
  for (const entry of m.values())
    if (entry) {
      const { r, f } = entry
      for (const [name, e] of m)
        if (e && e.r !== r && e.r.parentId === r.id)
          f['centerY.' + name] = e.r.rect[1] + e.r.rect[3] / 2 - r.rect[1] - r.rect[3] / 2
    }
  return m
}
function traceStats(step) {
  const out = {}
  for (const [k, els] of Object.entries(step.end)) {
    const poses = step.series.map((z) => z.values[k]?.[0]).filter(Boolean)
    const xs = poses.map((p) => p.localX).filter(Number.isFinite)
    const delta = xs.length && Number.isFinite(els[0]?.localX) ? els[0].localX - xs[0] : 0
    const max = delta >= 0 ? Math.max(...xs) : Math.min(...xs)
    out[k] = {
      count: els.length,
      masked: els.filter((e) => e.mask !== 'none').length,
      ...els[0],
      layers: els,
      overshoot: !!(delta && Math.sign(delta) * (max - els[0].localX) > 0),
      rotates: poses.some((v) => v.angle !== 0),
      peak: xs.length ? max : null,
    }
  }
  return out
}
function inspectTrace(dir, a, b, emit) {
  const steps = a.d.samples || [],
    other = b.d.samples || []
  if (
    !same(
      steps.map((s) => s.id),
      other.map((s) => s.id),
    )
  )
    throw Error('Trace steps differ')
  return steps.map((s, i) => {
    const t = other[i],
      x = traceStats(s),
      y = traceStats(t)
    const img = image(dir, s.png, s.digest),
      peer = image(dir, t.png, t.digest)
    const { region, ...screen } = surface(img, peer)
    for (const name of new Set([...Object.keys(x), ...Object.keys(y)]))
      emit(name, s.id, x[name], y[name], 'trace')
    // Wall-clock samples cannot establish exact timing equivalence.
    return {
      phase: s.id,
      screen,
      frames: [s.series.length, t.series.length],
      timing: 'requires-controlled-clock',
    }
  })
}
function tree(v) {
  return v.d.frames.map((f) => ({
    frame: f.frame,
    rows: f.rows.map((r) => [r.id, r.parentId, r.tag, r.kind, r.path]),
  }))
}
function fields(x, y) {
  const diffs = {}
  for (const k of groups) if (!same(x[k], y[k])) diffs[k] = [x[k], y[k]]
  return diffs
}
export function channels(dir, out, side, mode = 'both') {
  const m = contract(dir)
  if (
    !['visual', 'structure', 'both'].includes(mode) ||
    side === m.reference ||
    !m.sides.includes(side)
  )
    throw Error('Need a valid channel and implementation side')
  const jobs = m.jobs.filter((j) => j.side === side),
    refs = m.jobs.filter((j) => j.side === m.reference)
  const state = (j) => json([j.scene, j.state])
  unique(jobs.map(state), 'state')
  unique(refs.map(state), 'reference')
  if (!jobs.length) throw Error('No implementation snapshots')
  const reference = new Map(refs.map((r) => [state(r), r]))
  mkdir(out)
  const structure = { side, planHash: m.planHash, states: [], failed: 0 },
    visual = {
      side,
      planHash: m.planHash,
      states: [],
      failed: 0,
      basis: {},
      unmatched: {},
      paired: 0,
      reference: 0,
      implementation: 0,
    }
  const evidence = [
    [
      'scene',
      'state',
      'phase',
      'object',
      'field',
      'reference',
      'implementation',
      'evidence',
      'result',
    ],
  ]
  const inventory = [
    [
      'scene',
      'state',
      'side',
      'node',
      'peer',
      'basis',
      'visibility',
      'changedAtRect',
      'label',
      'path',
    ],
  ]
  for (const j of jobs) {
    const r = reference.get(state(j))
    if (!r || !same(r.viewport, j.viewport)) throw Error('Missing or different reference viewport')
    const [a, b] = [r, j].map((t) =>
      load(dir, { ...t, reference: m.reference }, m.results[t.serial]),
    )
    const base = { scene: j.scene, state: j.state, serial: [r.serial, j.serial] }
    if (!a || !b) {
      for (const v of [structure, visual]) {
        v.states.push({ ...base, status: 'blocked' })
        v.failed++
      }
      continue
    }
    const dom = same(tree(a), tree(b)),
      resources = same(
        a.d.resources.map((x) => x.sha256).sort(),
        b.d.resources.map((x) => x.sha256).sort(),
      )
    const sourceOK = dom
    structure.states.push({
      ...base,
      dom,
      resources,
      status: sourceOK ? 'same' : 'different-or-unverified',
    })
    if (!sourceOK) structure.failed++
    if (mode === 'structure') continue
    const { region, ...screen } = surface(a.img, b.img)
    const { pairs, remaining } = align(a.rows, b.rows)
    const gaps = [],
      changes = []
    const emit = (obj, phase, u, v, why) => {
      if (!u || !v) {
        evidence.push([
          j.scene,
          j.state,
          phase,
          obj,
          'presence',
          Number(!!u),
          Number(!!v),
          why,
          'unverified',
        ])
        gaps.push(obj)
        return
      }
      for (const k of new Set([...Object.keys(u), ...Object.keys(v)])) {
        const result = same(u[k], v[k]) ? 'same' : 'different'
        evidence.push([j.scene, j.state, phase, obj, k, u[k], v[k], why, result])
        if (result === 'different') changes.push([obj, phase, k])
      }
    }
    const [ma, mb] = [a, b].map(signals)
    for (const id of new Set([...ma.keys(), ...mb.keys()])) {
      const x = ma.get(id),
        y = mb.get(id)
      if (x && y)
        evidence.push([j.scene, j.state, 'static', id, 'presence', 1, 1, [x.r.id, y.r.id], 'same'])
      if (ma.get(id) === null || mb.get(id) === null) {
        gaps.push(['ambiguous', id])
        continue
      }
      emit(id, 'static', x?.f, y?.f, [x?.r.id, y?.r.id])
    }
    if (j.sweep) {
      if (!same(r.sweep, j.sweep)) throw Error('Sweep plan mismatch')
      emit(j.sweep.id, 'sweep', a.d.sweep.values, b.d.sweep.values, [r.serial, j.serial])
    }
    const trace = inspectTrace(dir, a, b, emit)
    function record(s, e, peer, basis) {
      const visibility = quality(e, region)
      if (visibility !== 'visible') gaps.push([s, e.id, visibility])
      inventory.push([
        j.scene,
        j.state,
        s,
        e.id,
        peer?.id,
        basis,
        visibility,
        region(e.rect),
        e.label,
        e.path,
      ])
    }
    const matched = pairs.map(({ x, y, basis }) => {
      record('reference', x, y, basis)
      record('implementation', y, x, basis)
      inc(visual.basis, basis)
      const diffs = fields(x, y)
      const local = pixels(a.img, b.img, x.rect, y.rect)
      return {
        ids: [x.id, y.id],
        basis,
        diffs,
        local,
        changed: !!Object.keys(diffs).length || local.status !== 'same',
      }
    })
    const pending = remaining.map(({ r, ...item }) => {
      record(item.side, r, null, item.cause)
      inc(visual.unmatched, item.cause)
      return { id: r.id, ...item }
    })
    const required = Array.isArray(j.required) ? j.required : []
    for (const name of required)
      if (
        ![ma, mb].every((map) =>
          [...map.keys()].some((k) => k === name || k.startsWith(name + '[')),
        )
      )
        gaps.push(name)
    if (
      !a.rows.length ||
      !b.rows.length ||
      !a.d.stable ||
      !b.d.stable ||
      [a, b].some((v) => v.d.warnings?.length || v.d.frames.some((f) => f.unreadable?.length))
    )
      gaps.push('incomplete-or-moving')
    if (screen.total !== j.viewport.width * j.viewport.height) gaps.push('viewport')
    const differences = matched.filter((o) => o.changed).length
    const fail =
      screen.status !== 'equal' ||
      pending.length ||
      gaps.length ||
      changes.length ||
      differences ||
      trace.length
    const file = String(j.serial) + '.json.gz'
    write(path.join(out, file), { ...base, matched, pending, gaps, changes, trace, screen })
    visual.states.push({
      ...base,
      file,
      screen,
      matched: matched.length,
      differences,
      pending: pending.length,
      gaps: gaps.length,
      changes: changes.length,
      trace,
      status: fail ? 'different-or-unverified' : 'same',
    })
    visual.reference += a.rows.length
    visual.implementation += b.rows.length
    visual.paired += matched.length
    if (fail) visual.failed++
  }
  const codes = {}
  if (mode !== 'visual') {
    codes.structure = structure.failed ? 2 : 0
    write(path.join(out, 'structure.json'), structure)
  }
  if (mode !== 'structure') {
    codes.visual = visual.failed ? 2 : 0
    write(path.join(out, 'visual.json'), visual)
    tsv(path.join(out, 'nodes.tsv'), inventory)
    tsv(path.join(out, 'signals.tsv'), evidence)
  }
  write(path.join(out, 'codes.json'), codes)
  console.log(
    json({ side, codes, states: jobs.length, paired: visual.paired, unmatched: visual.unmatched }),
  )
  return Math.max(...Object.values(codes))
}

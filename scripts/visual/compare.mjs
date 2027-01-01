import { annotate } from './layers.mjs'
import path from 'node:path'
import fs from 'node:fs'
import { read, write, hash, jsonHash, tsv, mkdir, safe, unique } from './io.mjs'
import { dependency } from './deps.mjs'
const key = (v) => JSON.stringify(v)
const groups = [
  'rect',
  'relative',
  'parts',
  'layout',
  'font',
  'paint',
  'texts',
  'pseudo',
  'icons',
  'image',
  'motion',
  'state',
  'label',
  'value',
]
const causes = {
  rect: '位置或尺寸',
  relative: '父容器内位置',
  parts: '图文间距、列边界及内部绘制',
  layout: '布局与间距',
  font: '文字样式',
  paint: '外观',
  texts: '实际文字与位置',
  pseudo: '伪元素与装饰',
  icons: '图标',
  image: '图片',
  motion: '动效',
  state: '交互状态',
  label: '名称与内容',
  value: '输入值',
}
function changes(x, y, field, add) {
  if (x === y) return
  if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
    if (Array.isArray(x) && x.length !== y.length) add(field + '.length', x.length, y.length)
    for (const name of new Set([...Object.keys(x), ...Object.keys(y)]))
      changes(x[name], y[name], field + '.' + name, add)
  } else add(field, x ?? null, y ?? null)
}
function confidence(prop, a, b) {
  if (a.unstable || b.unstable) return 'dynamic'
  const group = prop.split('.')[0]
  if (['label', 'value', 'image'].includes(group) || prop.endsWith('.label')) return 'content'
  if (group === 'state') return 'behavior'
  if (group === 'motion' || /transition|animation/.test(prop)) return 'motion'
  if (group === 'relative' || group === 'layout' || prop.endsWith('.length')) return 'layout'
  if (
    a.state.disabled !== b.state.disabled ||
    a.state.selected !== b.state.selected ||
    a.state.checked !== b.state.checked ||
    a.state.expanded !== b.state.expanded
  )
    return 'state-dependent'
  if (group === 'rect' && a.label !== b.label) return 'content-dependent'
  if (a.hit !== 'self' || b.hit !== 'self') return 'verify-layer'
  return 'visual'
}
function index(rows) {
  const out = new Map()
  for (const row of rows) {
    const ids = row.aliases.length
      ? row.aliases.map((v) => '@' + v)
      : ['auto:' + key([row.kind, ...row.scope, row.label])]
    for (const id of ids) {
      if (!out.has(id)) out.set(id, [])
      out.get(id).push(row)
    }
  }
  return out
}
export function pair(a, b) {
  const left = index(a),
    right = index(b),
    records = []
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const l = left.get(id) || [],
      r = right.get(id) || []
    const status =
      l.length > 1 || r.length > 1
        ? 'ambiguous'
        : !l.length
          ? 'implementation-only'
          : !r.length
            ? 'reference-only'
            : 'paired'
    records.push({ id, status, l, r })
  }
  return records
}
export function pixels(a, b, boxA, boxB, diff) {
  const ax = Math.floor(boxA[0]),
    ay = Math.floor(boxA[1]),
    bx = Math.floor(boxB[0]),
    by = Math.floor(boxB[1]),
    w = Math.round(boxA[2]),
    h = Math.round(boxA[3])
  if (w !== Math.round(boxB[2]) || h !== Math.round(boxB[3])) return { status: 'size' }
  if (
    !w ||
    !h ||
    Math.min(ax, ay, bx, by) < 0 ||
    ax + w > a.width ||
    ay + h > a.height ||
    bx + w > b.width ||
    by + h > b.height
  )
    return { status: 'clipped' }
  let changed = 0,
    max = 0,
    sum = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((y + ay) * a.width + x + ax) * 4,
        j = ((y + by) * b.width + x + bx) * 4
      let d = 0
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(a.data[i + k] - b.data[j + k]))
      if (diff) {
        diff.data[i] = d
        diff.data[i + 1] = 0
        diff.data[i + 2] = 0
        diff.data[i + 3] = 255
      }
      if (d) changed++
      max = Math.max(max, d)
      sum += d
    }
  return { status: changed ? 'different' : 'same', total: w * h, changed, max, mean: sum / (w * h) }
}
function image(file, hashExpected, PNG) {
  const bytes = fs.readFileSync(file)
  if (hash(bytes) !== hashExpected) throw Error('Changed screenshot ' + file)
  return PNG.sync.read(bytes)
}
function raw(dir, r, PNG) {
  if (r.status !== 'captured') return null
  const rec = read(path.join(dir, safe(r.raw)), r.digest)
  if (
    rec.scene !== r.scene ||
    rec.state !== r.state ||
    rec.side !== r.side ||
    rec.imageHash !== r.imageHash
  )
    throw Error('Receipt mismatch')
  return {
    rows: annotate(rec.frames.flatMap((f) => f.rows)),
    resources: rec.resources.map((r) => [r.type, r.url, r.sha256]).sort(),
    frames: rec.frames,
    events: rec.events,
    image: image(path.join(dir, safe(r.png)), r.imageHash, PNG),
  }
}
function findings(a, b, id, add) {
  for (const group of groups) {
    changes(a[group], b[group], group, (field, x, y) => {
      const type = confidence(field, a, b)
      add(id, field, x, y, type, causes[group])
    })
  }
}
export function contract(dir) {
  const m = read(path.join(dir, 'manifest.json')),
    frozen = read(path.join(dir, 'plan.json'))
  if (jsonHash(frozen) !== m.planHash || Object.keys(frozen).some((k) => key(frozen[k]) !== key(m[k])))
    throw Error('Plan changed')
  if (!m.jobs.length || m.results.length !== m.jobs.length) throw Error('Incomplete manifest')
  for (const [i, j] of m.jobs.entries()) {
    const r = m.results[i]
    if (
      !r ||
      j.serial !== i ||
      ['serial', 'side', 'scene', 'state'].some((k) => r[k] !== j[k]) ||
      !['blocked', 'captured'].includes(r.status)
    )
      throw Error('Missing or mismatched capture ' + i)
  }
  return m
}
const columns = [
  'scene',
  'state',
  'object',
  'field',
  'reference',
  'implementation',
  'type',
  'cause',
  'referenceIDs',
  'implementationIDs',
]
export function compare(dir, out, side) {
  const m = contract(dir),
    PNG = dependency('pngjs').PNG
  if (!side || side === m.reference || !m.sides.includes(side))
    throw Error('Specify a valid implementation side')
  const ref = new Map(
    m.results.filter((x) => x.side === m.reference).map((x) => [key([x.scene, x.state]), x]),
  )
  const jobs = m.results.filter((x) => x.side === side)
  if (!jobs.length) throw Error('Empty side')
  mkdir(out)
  const summary = {
    schema: 1,
    side,
    reference: m.reference,
    planHash: m.planHash,
    browser: m.browser,
    engine: m.engine,
    scenes: [],
    totals: {},
  }
  const stats = [
    [
      'scene',
      'state',
      'paired',
      'referenceOnly',
      'implementationOnly',
      'ambiguous',
      'findings',
      'pixelChanges',
      'blocked',
    ],
  ]
  for (const job of jobs) {
    const { scene, state } = job,
      base = ref.get(key([scene, state]))
    if (!base) throw Error('Missing reference scene')
    const a = raw(dir, base, PNG),
      b = raw(dir, job, PNG),
      stem = String(job.serial).padStart(5, '0')
    const page = {
      scene,
      state,
      ref: base.raw,
      impl: job.raw,
      baseDigest: base.digest,
      referenceImage: base.imageHash,
      implementationImage: job.imageHash,
      viewport: job.viewport,
      blocked: !a || !b,
      moving: (base.moving || 0) + (job.moving || 0),
      refFingerprint: a ? jsonHash(a.rows.map(({ path, styleIndex, motionId, ...rest }) => rest)) : null,
      referenceResources: a ? jsonHash(a.resources) : null,
      errors: [base.error, job.error].filter(Boolean),
      warnings: [...(base.warnings || []), ...(job.warnings || [])],
      counts: { paired: 0, 'reference-only': 0, 'implementation-only': 0, ambiguous: 0 },
    }
    const evidence = { rows: [], pairs: [] }
    if (!page.blocked) {
      const box = [0, 0, a.image.width, a.image.height]
      const diff = new PNG({ width: a.image.width, height: a.image.height })
      page.pixels = pixels(a.image, b.image, box, [0, 0, b.image.width, b.image.height], diff)
      if (page.pixels.status !== 'size') {
        page.diff = stem + '.png'
        fs.writeFileSync(path.join(out, page.diff), PNG.sync.write(diff))
      }
      const pairs = pair(a.rows, b.rows)
      for (const { id, status, l, r } of pairs) {
        const ids = [l.map((x) => x.id), r.map((x) => x.id)]
        const add = (id, field, x, y, type, cause) => evidence.rows.push({ id, field, x, y, type, cause })
        const result = { id, status, ids }
        page.counts[status]++
        if (status !== 'paired') add(id, 'presence', l.length, r.length, 'review', status)
        else {
          const x = l[0],
            y = r[0]
          result.unstable = !!(x.unstable || y.unstable)
          result.sameSize = key(x.rect.slice(2)) === key(y.rect.slice(2))
          result.sameGeometry = key(x.rect) === key(y.rect)
          findings(x, y, id, add)
          result.pixels =
            x.hit === 'outside' || y.hit === 'outside'
              ? { status: 'outside' }
              : pixels(a.image, b.image, x.rect, y.rect)
          if (result.pixels.status === 'different')
            add(id, 'pixels', 0, result.pixels.changed, 'pixels', '局部成像')
          result.domChanged = x.tag !== y.tag || x.path !== y.path
          result.path = [x.path, y.path]
        }
        evidence.pairs.push(result)
      }
    }
    page.file = stem + '.json.gz'
    write(path.join(out, page.file), evidence)
    page.digest = hash(fs.readFileSync(path.join(out, page.file)))
    page.findings = evidence.rows.length
    const byID = new Map(evidence.pairs.map((p) => [p.id, p.ids]))
    tsv(path.join(out, stem + '.tsv'), [
      columns,
      ...evidence.rows.map((e) => [
        scene,
        state,
        e.id,
        e.field,
        e.x,
        e.y,
        e.type,
        e.cause,
        ...byID.get(e.id),
      ]),
    ])
    summary.scenes.push(page)
    for (const e of evidence.rows) summary.totals[e.type] = (summary.totals[e.type] || 0) + 1
    stats.push([
      scene,
      state,
      ...Object.values(page.counts),
      page.findings,
      page.pixels?.changed,
      page.blocked,
    ])
  }
  tsv(path.join(out, 'summary.tsv'), stats)
  summary.ambiguous = summary.scenes.reduce((sum, s) => sum + s.counts.ambiguous, 0)
  summary.moving = summary.scenes.filter((s) => s.moving).length
  summary.blocked = summary.scenes.filter((s) => s.blocked).length
  summary.different = summary.scenes.filter((s) => s.findings || s.pixels?.status !== 'same').length
  write(path.join(out, 'summary.json'), summary)
  console.log(
    JSON.stringify({ side, states: jobs.length, blocked: summary.blocked, types: summary.totals }),
  )
  return summary.blocked || summary.moving || summary.ambiguous ? 2 : summary.different ? 1 : 0
}
export function regression(before, after, out) {
  const a = read(path.join(before, 'summary.json')),
    b = read(path.join(after, 'summary.json'))
  for (const k of ['browser', 'engine', 'reference'])
    if (a[k] !== b[k]) throw Error('Changed baseline ' + k)
  const id = (s) => key([s.scene, s.state])
  for (const s of [a, b]) unique(s.scenes.map(id), 'snapshot')
  const index = (s) => new Map(s.scenes.map((v) => [id(v), v]))
  const am = index(a),
    bm = index(b),
    stats = {},
    rows = [['scene', 'state', 'object', 'field', 'result', 'before', 'after']]
  if (!am.size || !bm.size) throw Error('Empty comparison')
  for (const k of new Set([...am.keys(), ...bm.keys()])) {
    const s = am.get(k),
      t = bm.get(k)
    const note = (what, obj = '', field = '', x = '', y = '') => {
      stats[what] = (stats[what] || 0) + 1
      rows.push([...JSON.parse(k), obj, field, what, x, y])
    }
    if (!s || !t || s.blocked || t.blocked) {
      note('unverified')
      continue
    }
    if (
      (s.baseDigest !== t.baseDigest &&
        (!s.refFingerprint ||
          s.refFingerprint !== t.refFingerprint ||
          s.referenceResources !== t.referenceResources)) ||
      s.referenceImage !== t.referenceImage ||
      key(s.viewport) !== key(t.viewport)
    ) {
      note('baseline-changed')
      continue
    }
    if (s.moving || t.moving) note('dynamic-scene')
    const snapshots = [s, t].map((p, i) => read(path.join(i ? after : before, safe(p.file)), p.digest))
    const idx = (d) => new Map(d.rows.map((e) => [key([e.id, e.field]), e]))
    const [x, y] = snapshots.map(idx),
      match = new Map(snapshots[1].pairs.map((p) => [p.id, p.unstable ? 'dynamic' : p.status]))
    for (const j of new Set([...x.keys(), ...y.keys()])) {
      const v = x.get(j),
        w = y.get(j),
        e = v || w,
        paired = match.get(e.id) === 'paired'
      const status =
        !paired || v?.type === 'dynamic' || w?.type === 'dynamic'
          ? 'unverified'
          : !v
            ? 'new'
            : !w
              ? 'resolved'
              : key(v.y) === key(w.y)
                ? 'unchanged'
                : 'changed'
      note(status, e.id, e.field, v?.y, w?.y)
    }
    const old = s.pixels?.changed,
      now = t.pixels?.changed
    note(
      old == null || now == null
        ? 'unverified'
        : now > old
          ? 'screen-increased'
          : now < old
            ? 'screen-decreased'
            : 'screen-equal',
      '@scene',
      'pixels',
      old,
      now,
    )
  }
  mkdir(out)
  write(path.join(out, 'summary.json'), stats)
  tsv(path.join(out, 'regression.tsv'), rows)
  console.log(JSON.stringify(stats))
  return stats.unverified || stats['dynamic-scene'] || stats['baseline-changed']
    ? 2
    : stats.new || stats.changed || stats['screen-increased']
      ? 1
      : 0
}

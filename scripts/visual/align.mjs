// Scope and ownership determine identity. Never use the value being judged
// (distance, pixels, font, colour or style) to break a tie.
const key = JSON.stringify
const norm = (v) =>
  String(v ?? '')
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .trim()
const family = (r) =>
  r.tag === 'tr'
    ? 'row'
    : r.tag === 'td' || ['rowheader', 'gridcell'].includes(r.kind)
      ? 'cell'
      : r.tag === 'th'
        ? 'columnheader'
        : r.kind
const region = (r) => [r.scope[0], norm(r.scope[3])]
const named = (r) => norm(r.label)
const header = (r) => norm(r.scope[1])
const context = (r) => [...region(r), header(r)]
const indexed = /\[\d+\]$/
function index(rows, fn) {
  const m = new Map()
  for (const r of rows) {
    const v = fn(r)
    if (v == null) continue
    const k = key(v)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return m
}
function graph(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]))
  if (byId.size !== rows.length) throw Error('Duplicate raw node')
  const roots = rows.filter((r) => family(r) === 'row')
  // Transparent table rows can be absent from the paint inventory. A cell's
  // actual parent ID still supplies a stable group inside this snapshot.
  for (const e of rows)
    if (family(e) === 'cell' && e.parentId && !byId.has(e.parentId)) {
      const group = {
        id: e.parentId,
        kind: 'row',
        tag: 'tr',
        virtual: true,
        scope: [e.scope[0], '', '', e.scope[3]],
        cells: [],
      }
      roots.push(group)
      byId.set(group.id, group)
    }
  for (const e of rows) if (family(e) === 'cell') byId.get(e.parentId)?.cells?.push(e)
  for (const p of roots.filter((r) => r.virtual)) {
    const rects = p.cells.map((r) => r.rect)
    const l = Math.min(...rects.map((r) => r[0])),
      t = Math.min(...rects.map((r) => r[1]))
    p.rect = [
      l,
      t,
      Math.max(...rects.map((r) => r[0] + r[2])) - l,
      Math.max(...rects.map((r) => r[1] + r[3])) - t,
    ]
  }
  const tableRows = index(roots, (r) => region(r))
  const owner = new Map(),
    cols = new Map()
  for (const r of rows) {
    if (family(r) === 'row') continue
    let p = byId.get(r.parentId),
      seen = new Set()
    while (p && family(p) !== 'row') {
      if (seen.has(p)) throw Error('Parent cycle')
      seen.add(p)
      p = byId.get(p.parentId)
    }
    // Some measurement trees omit non-painting wrappers. Recover containment
    // only within a table field and only with a single candidate row.
    if (!p && header(r) && family(r) !== 'columnheader') {
      const [x, y, w, h] = r.rect
      const inside = (tableRows.get(key(region(r))) || []).filter(
        ({ rect: [l, t, a, b] }) =>
          x + w / 2 >= l && x + w / 2 < l + a && y + h / 2 >= t && y + h / 2 < t + b,
      )
      if (inside.length === 1) p = inside[0]
    }
    if (p) {
      owner.set(r, p)
      if (family(r) === 'cell' && header(r) && named(r)) {
        if (!cols.has(p)) cols.set(p, [])
        cols.get(p).push([header(r), named(r)])
      }
    }
  }
  return { rows, byId, roots, owner, cols }
}
export function align(left, right) {
  const a = graph(left),
    b = graph(right)
  const pairs = [],
    links = new Map(),
    back = new Map(),
    conflicts = new Set()
  function connect(x, y, basis) {
    if (!x || !y || links.has(x) || back.has(y) || conflicts.has(x) || conflicts.has(y)) return
    const stable = (r) => (r.aliases ?? []).filter((id) => id.includes('[key='))
    if (stable(x).length || stable(y).length) {
      if (!stable(x).some((id) => stable(y).includes(id))) {
        conflicts.add(x)
        conflicts.add(y)
        return
      }
    }
    if (!x.virtual && !y.virtual) pairs.push({ x, y, basis })
    links.set(x, y)
    back.set(y, x)
  }
  function pass(name, fn, filter = () => true) {
    const L = index(left, (r) => (filter(r, a) ? fn(r, a) : null)),
      R = index(right, (r) => (filter(r, b) ? fn(r, b) : null))
    for (const [k, v] of L)
      if (v.length === 1 && R.get(k)?.length === 1) connect(v[0], R.get(k)[0], name)
  }
  // User-supplied non-repeating handles are explicit assertions of identity.
  // Multiple names may refer to one object, but cannot silently fork a match.
  const aliases = (rows) => {
    const m = new Map()
    for (const r of rows)
      for (const id of r.aliases.filter((v) => !indexed.test(v))) {
        if (!m.has(id)) m.set(id, [])
        m.get(id).push(r)
      }
    return m
  }
  const la = aliases(left),
    ra = aliases(right),
    edges = new Map()
  function edge(u, v) {
    if (!edges.has(u)) edges.set(u, new Set())
    edges.get(u).add(v)
  }
  for (const [k, u] of la) {
    const v = ra.get(k)
    if (!v) continue
    if (u.length !== 1 || v.length !== 1) {
      for (const r of [...u, ...v]) conflicts.add(r)
      continue
    }
    edge(u[0], v[0])
    edge(v[0], u[0])
  }
  for (const [r, targets] of edges)
    if (targets.size !== 1) {
      conflicts.add(r)
      for (const t of targets) conflicts.add(t)
    }
  for (const r of left) if (edges.has(r)) connect(r, [...edges.get(r)][0], 'binding')
  // A unique common field value is a row witness. Reject conflicting votes,
  // e.g. where distinct rows have swapped a mutable status column.
  function witnesses(g) {
    const all = []
    for (const [r, fields] of g.cols)
      for (const field of fields) {
        all.push({ r, field })
        // Tokens are row witnesses only when unique within their field on BOTH sides.
        for (const token of new Set(
          field[1].match(
            /(?<![\p{L}\p{N}])(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{5,}(?![\p{L}\p{N}])/gu,
          ) || [],
        ))
          all.push({ r, field: [field[0], token, 'token'] })
      }
    return index(all, (o) => [...region(o.r), ...o.field])
  }
  const wa = witnesses(a),
    wb = witnesses(b),
    votes = new Map()
  function vote(x, y, k) {
    if (!votes.has(x)) votes.set(x, new Map())
    const m = votes.get(x)
    if (!m.has(y)) m.set(y, new Set())
    m.get(y).add(k)
  }
  for (const [k, v] of wa) {
    if (v.length !== 1 || wb.get(k)?.length !== 1) continue
    const x = v[0].r,
      y = wb.get(k)[0].r
    vote(x, y, k)
    vote(y, x, k)
  }
  for (const x of a.roots) {
    const v = votes.get(x)
    if (v?.size !== 1) continue
    const [y] = v.keys()
    if (votes.get(y)?.size === 1) connect(x, y, 'row-field')
  }
  const ownerKey = (r, g) => {
    const row = g.owner.get(r)
    if (!row) return undefined
    const other = g === a ? links.get(row) : back.get(row)
    return other ? (g === a ? row.id : other.id) : null
  }
  pass('row-column', (r, g) => {
    const row = ownerKey(r, g)
    if (!row || !header(r)) return
    return [row, header(r), family(r), family(r) === 'cell' ? '' : named(r)]
  })
  // A unique name in a *different* row is not a reliable identity.
  function independent(r, g) {
    return !g.owner.has(r) && family(r) !== 'row' && !r.scope[2]
  }
  pass('semantic', (r) => (named(r) ? [...context(r), family(r), named(r)] : null), independent)
  pass('column', (r) =>
    family(r) === 'columnheader' && named(r) ? [...region(r), named(r)] : null,
  )
  for (let i = 0; i < 8; i++) {
    const size = pairs.length
    pass('owner', (r, g) => {
      const p = g.byId.get(r.parentId)
      const peer = g === a ? links.get(p) : back.get(p)
      if (!peer || ownerKey(r, g) === null) return
      return [g === a ? p.id : peer.id, ...context(r), family(r), named(r)]
    })
    if (size === pairs.length) break
  }
  pass('field-leaf', (r, g) => {
    const row = ownerKey(r, g)
    if (!row || !header(r) || family(r) === 'cell' || family(r) === 'columnheader') return
    return [row, header(r), family(r)]
  })
  pass('field-caption', (r, g) => {
    const row = ownerKey(r, g)
    if (!row || !header(r) || !named(r) || !['button', 'text', 'link'].includes(r.kind)) return
    return [row, header(r), named(r)]
  })
  // Label and correspondingly named action can be separate layers.
  pass(
    'caption',
    (r) =>
      named(r) && ['label', 'text'].includes(r.kind) && r.tag !== 'input'
        ? [...context(r), named(r)]
        : null,
    independent,
  )
  pass(
    'editor',
    (r) =>
      named(r) && ['input', 'textarea', 'select'].includes(r.tag)
        ? [...context(r), named(r)]
        : null,
    independent,
  )
  const slots = new Map()
  for (const [g, linked] of [
    [a, links],
    [b, back],
  ]) {
    const siblings = index(g.rows, (r) => r.parentId)
    for (const item of g.rows) {
      if (!item.parentId || !independent(item, g)) continue
      const set = siblings.get(key(item.parentId))
      const labels = set.filter(
        (e) => e !== item && linked.has(e) && ['text', 'label'].includes(e.kind) && named(e),
      )
      if (labels.length !== 1 || set.length !== 2) continue
      const ref = g === a ? labels[0] : linked.get(labels[0])
      slots.set(item, ref.id)
    }
  }
  pass('labelled-control', (r) => (slots.has(r) ? [...context(r), slots.get(r)] : null))
  // Keep location-only candidates out of the identity graph.
  const remaining = []
  for (const [g, h, linked, reverse, side] of [
    [a, b, links, back, 'reference'],
    [b, a, back, links, 'implementation'],
  ]) {
    const loose = (r) => [...context(r), family(r), named(r)]
    const options = index(h.rows, loose)
    const grouped = index(h.rows, (r) => [...context(r), family(r)])
    for (const r of g.rows) {
      if (linked.has(r) && !linked.get(r).virtual) continue
      const candidates = options.get(key(loose(r))) || []
      const related = grouped.get(key([...context(r), family(r)])) || []
      const row = g.owner.get(r)
      const cause = linked.get(r)?.virtual
        ? 'virtual-owner'
        : conflicts.has(r)
          ? 'binding-conflict'
          : row && !linked.has(row)
            ? 'unresolved-row'
            : candidates.length
              ? 'non-unique'
              : related.length
                ? 'different-content-or-wrapper'
                : 'one-sided'
      remaining.push({
        r,
        side,
        cause,
        candidates: candidates.map((n) => n.id),
        available: candidates.filter((n) => !reverse.has(n)).length,
        owner: row?.id,
        ownerPeer: linked.get(row)?.id,
        virtualPeer: linked.get(r)?.virtual ? linked.get(r).id : undefined,
        related: related.length,
      })
    }
  }
  if (left.length + right.length !== 2 * pairs.length + remaining.length) throw Error('Lost nodes')
  return { pairs, remaining }
}

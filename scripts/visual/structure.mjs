import path from 'node:path'
import { buildIndex } from './source-index.mjs'
import { read, write, mkdir, tsv, jsonHash } from './io.mjs'

// A declaration comparison, not a rendering oracle. Keep order, ancestry,
// repetitions, source locations, unresolved expressions and component boundaries.
function declarations(index) {
  return index.nodes.map((n) => ({
    shape: {
      parents: n.parents.map((p) => p.tag),
      tag: n.tag,
      attributes: Object.keys(n.attrs)
        .map((k) => ({ className: 'class', htmlFor: 'for', tabIndex: 'tabindex' })[k] || k)
        .sort(),
      events: n.events.map((k) => String(k).toLowerCase()).sort(),
      role: n.attrs.role ?? null,
      type: n.attrs.type ?? null,
    },
    at: [n.file, n.line, n.column],
    owner: n.component,
    origin: n.origin,
    dynamic: !!(
      n.dynamic?.length ||
      n.spreads?.length ||
      ['template', 'createElement', 'column-config'].includes(n.origin) ||
      /^[A-Z]/.test(n.tag)
    ),
  }))
}
export function structure(file, out) {
  const cfg = read(file),
    base = path.dirname(path.resolve(file))
  const html = buildIndex(cfg.html, base, 'html'),
    react = buildIndex(cfg.react, base, 'react')
  const a = declarations(html),
    b = declarations(react)
  const diffs = [['ordinal', 'reference', 'implementation', 'HTML', 'JSX']]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (JSON.stringify(a[i]?.shape) !== JSON.stringify(b[i]?.shape))
      diffs.push([i, a[i]?.at, b[i]?.at, a[i]?.shape, b[i]?.shape])
  }
  const warnings = [...html.warnings, ...react.warnings]
  const dynamic = [a, b].map((list) => list.filter((d) => d.dynamic).length)
  const code =
    !a.length || !b.length || diffs.length > 1 || warnings.length || dynamic.some(Boolean) ? 2 : 0
  const summary = {
    code,
    config: jsonHash(cfg),
    files: [html.files, react.files],
    nodes: [a.length, b.length],
    dynamic,
    differentSlots: diffs.length - 1,
    warnings,
  }
  mkdir(out)
  write(path.join(out, 'reference.json.gz'), a)
  write(path.join(out, 'implementation.json.gz'), b)
  tsv(path.join(out, 'declarations.tsv'), diffs)
  write(path.join(out, 'structure.json'), summary)
  console.log(
    JSON.stringify({ code, nodes: summary.nodes, dynamic, differentSlots: diffs.length - 1 }),
  )
  return code
}

// Static resolution deliberately covers only selectors whose meaning the index preserves.
// Unresolved selectors and media conditions remain in declarations.tsv for browser verification.
import { reactKey } from './source-index.mjs'
const simple = /^(?:[a-zA-Z][\w-]*|\*)?(?:[.#][\w-]+)*$/
function compound(s, e) {
  if (!e || !s || !simple.test(s)) return false
  const tag = s.match(/^[a-zA-Z][\w-]*/)?.[0]
  if (tag && tag !== e.tag) return false
  return [...s.matchAll(/([.#])([\w-]+)/g)].every(([, kind, token]) =>
    kind === '#'
      ? token === e.id
      : String(e.classes || '')
          .split(/\s+/)
          .includes(token),
  )
}
function score(selector, chain) {
  const list = selector
    .trim()
    .replace(/\s*>\s*/g, ' > ')
    .split(/\s+/)
  if (!list.length || list.some((v) => v !== '>' && !simple.test(v))) return null
  let n = chain.length - 1
  if (!compound(list.pop(), chain[n--])) return null
  while (list.length) {
    const immediate = list.at(-1) === '>'
    if (immediate) list.pop()
    const query = list.pop()
    while (n >= 0 && !compound(query, chain[n])) {
      if (immediate) return null
      n--
    }
    if (n < 0) return null
    n--
  }
  return [
    (selector.match(/#/g) || []).length,
    (selector.match(/\./g) || []).length,
    (selector.match(/(?:^|[>\s])[a-zA-Z]/g) || []).length,
  ]
}
function stronger(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}
export function staticStyles(idx, candidate) {
  const node = candidate.match.best
  if (!node) return {}
  const chain = [
    ...node.parents,
    { tag: node.tag, classes: node.attrs.className || node.attrs.class, id: node.attrs.id },
  ]
  const resolved = new Map()
  function put(d, weight, selector) {
    const name = reactKey(d.prop)
    const order = [Number(!!d.important), ...weight]
    const prev = resolved.get(name)
    if (!prev || stronger(order, prev.order)) resolved.set(name, { ...d, order, selector })
  }
  for (const rule of idx.rules) {
    if (rule.context.length || rule.embedded?.file !== node.embedded?.file) continue
    for (const s of rule.selectors) {
      const weight = score(s.selector, chain)
      if (weight) for (const decl of rule.declarations) put(decl, [0, ...weight], s.selector)
    }
  }
  for (const d of node.inline) put(d, [1, 0, 0, 0], 'inline')
  return Object.fromEntries(resolved)
}
const noUnit = new Set([
  'zIndex',
  'fontWeight',
  'opacity',
  'order',
  'flex',
  'flexGrow',
  'flexShrink',
  'lineHeight',
  'zoom',
  'scale',
  'gridColumn',
  'gridRow',
  'strokeWidth',
  'fillOpacity',
  'orphans',
  'widows',
  'aspectRatio',
  'columnCount',
])
export function reactValue(name, val) {
  if (
    typeof val === 'string' &&
    /^-?(?:\d+|\d*\.\d+)px$/.test(val) &&
    !name.startsWith('--') &&
    !noUnit.has(name)
  )
    return Number(val.slice(0, -2))
  return val
}
export function expressionHint(a, b) {
  const x = a?.value,
    y = b?.value
  if (!a || !b) return '单侧声明，检查继承及组件默认值'
  if (typeof x === 'object' || typeof y === 'object' || /var\(|calc\(/.test(x + ' ' + y))
    return '变量或表达式，需验证最终值'
  if (
    x === y ||
    reactValue(reactKey(a.prop), x) === y ||
    (String(x) === String(y) && noUnit.has(reactKey(a.prop)))
  )
    return '数值或表示相同'
  return '声明不同，核实组件覆盖'
}

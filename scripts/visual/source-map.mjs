import { staticStyles, reactValue, expressionHint } from './source-style.mjs'
import path from 'node:path'
import { buildIndex, jsxProps, reactKey } from './source-index.mjs'
import { read, write, hash, tsv, mkdir, jsonHash, safe } from './io.mjs'
import { contract } from './compare.mjs'
import { dependency } from './deps.mjs'
import fs from 'node:fs'
const ts = dependency('typescript'),
  parse = dependency('parse5'),
  css = dependency('postcss')
const norm = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
const at = (r) =>
  r ? r.file + ':' + r.line + ':' + r.column + (r.embedded ? ' (' + at(r.embedded) + ')' : '') : ''
const attr = (node, k) => (typeof node?.attrs?.[k] === 'string' ? node.attrs[k] : '')
const words = (v) => norm(v).split(' ').filter(Boolean)
const classes = (n) => words(attr(n, 'class') || attr(n, 'className'))
const refText = (n) =>
  [n.text, ...['aria-label', 'title', 'placeholder', 'alt'].map((k) => attr(n, k))].filter(Boolean)
const parts = (s = '') =>
  s.split(' > ').map((x) => ({
    tag: x.split(/[.#]/)[0],
    classes: x.split('.').slice(1),
    id: x.split('#')[1]?.split('.')[0],
  }))
function autoBindings(html, react) {
  const attrs = ['data-testid', 'id', 'aria-label', 'title', 'placeholder', 'alt']
  const index = new Map()
  for (const node of react.nodes) {
    for (const key of attrs) {
      const v = attr(node, key)
      if (v) index.set(key + '=' + v, { attrs: { [key]: v } })
    }
    if (node.text) index.set('text=' + node.text, { text: node.text })
    for (const cls of classes(node)) index.set('class=' + cls, { class: cls })
  }
  const targets = []
  for (const [i, node] of html.nodes.entries()) {
    const keys = [
      ...attrs.map((k) => k + '=' + attr(node, k)),
      'text=' + node.text,
      ...classes(node).map((c) => 'class=' + c),
    ]
    const key = keys.find((x) => index.has(x))
    if (!key) continue
    targets.push({ id: 'markup-' + i, html: { index: i }, react: index.get(key) })
  }
  return targets
}
function candidates(idx, row, hint) {
  const dom = parts(row?.path),
    el = dom.at(-1),
    tokens = new Set(dom.flatMap((p) => p.classes))
  const chosen = []
  for (const [i, n] of idx.nodes.entries()) {
    if (
      hint &&
      ((hint.index != null && hint.index !== i) ||
        (hint.file && !n.file.endsWith(hint.file)) ||
        (hint.line && hint.line !== n.line) ||
        (hint.tag && hint.tag !== n.tag) ||
        (hint.component && hint.component !== n.component) ||
        (hint.class && !classes(n).includes(hint.class)) ||
        (hint.text && !refText(n).includes(hint.text)) ||
        (hint.id && attr(n, 'id') !== hint.id) ||
        (hint.attrs && !Object.entries(hint.attrs).every(([k, v]) => n.attrs[k] === v)))
    )
      continue
    const why = []
    let score = 0
    if (hint && Object.keys(hint).length) {
      score += 50
      why.push('source filter')
    }
    if (row) {
      if (el.id && attr(n, 'id') === el.id) {
        score += 28
        why.push('id')
      }
      if (row.label && refText(n).includes(row.label)) {
        score += 12
        why.push('label')
      }
      const cls = classes(n).filter((c) => el.classes.includes(c))
      if (cls.length) {
        score += 10 + cls.length
        why.push('class ' + cls.join(' '))
      }
      if (n.tag.toLowerCase() === row.tag.toLowerCase()) score += 3
      if (n.origin === 'column-config' && row.kind === 'columnheader' && n.text === row.label) {
        score += 9
        why.push('header config')
      }
      if (n.parents.some((p) => words(p.classes).some((c) => tokens.has(c)))) {
        score += 4
        why.push('ancestor')
      }
    }
    if (score >= 10) chosen.push({ i, score, why })
  }
  chosen.sort((a, b) => b.score - a.score)
  const top = chosen.filter((x) => x.score === chosen[0]?.score)
  return {
    best: top.length === 1 ? idx.nodes[top[0].i] : null,
    status: !top.length
      ? 'missing'
      : top.length > 1
        ? 'ambiguous'
        : hint
          ? 'filtered'
          : 'candidate',
    options: chosen.slice(0, 5).map((c) => [at(idx.nodes[c.i]), c.score, c.why]),
    matches: chosen.length,
  }
}
function selectorHints(idx, node, row) {
  const lineage = parts(row?.path)
  const current = lineage.at(-1)
  const own = new Set([...classes(node), ...current.classes])
  const ancestors = new Set([
    ...lineage.slice(0, -1).flatMap((x) => x.classes),
    ...(node?.parents || []).flatMap((x) => words(x.classes)),
  ])
  const tags = [row?.tag, node?.tag].filter(Boolean).map((t) => t.toLowerCase())
  const matches = []
  for (const [i, rule] of idx.rules.entries()) {
    if (node && rule.embedded?.file !== node.embedded?.file) continue
    let score = 0
    for (const sel of rule.selectors) {
      const some = ([kind, v]) =>
        kind === 'id'
          ? attr(node, 'id') === v || current.id === v
          : kind === 'tag'
            ? tags.includes(v.toLowerCase())
            : own.has(v)
      if (!sel.right.length || !sel.right.some(some)) continue
      if (sel.right.some(([t, v]) => t === 'tag' && !tags.includes(v.toLowerCase()))) continue
      const direct = sel.right.filter(some),
        context = sel.context.filter(([t, v]) => t === 'class' && ancestors.has(v))
      const rank = direct.reduce((v, x) => v + (x[0] === 'tag' ? 1 : 10), 0) + context.length * 3
      if (rank > score) score = rank
    }
    if (score > 0) matches.push({ i, score, location: at(rule) })
  }
  return matches.sort((a, b) => b.score - a.score || b.i - a.i)
}
function styleDecls(decls) {
  const output = Object.create(null)
  for (const d of decls)
    if (
      !d.important &&
      typeof d.value === 'string' &&
      !/url\(|expression\(|\[long literal/i.test(d.value)
    )
      output[reactKey(d.prop)] = d.value
  return output
}
export function jsxSketch(node) {
  // Generate an inert structural sketch, never interpolate executable template source.
  if (!node || !node.fragment || node.fragment.startsWith('[long literal')) return null
  const tree = parse.parseFragment(node.fragment)
  function emit(el) {
    if (el.nodeName === '#text') return norm(el.value) ? '{' + JSON.stringify(el.value) + '}' : ''
    if (el.nodeName === '#comment' && el.data === 'dynamic') return '{/* dynamic slot */}'
    if (
      !el.tagName ||
      !/^[a-z][\w-]*$/.test(el.tagName) ||
      /^(script|style|base|noscript|link|meta|form|iframe|object|embed|video|audio|source|img|use|image|foreignObject|animate|set|template)$/i.test(
        el.tagName,
      ) ||
      el.tagName.includes('-')
    )
      return ''
    const attrs = Object.fromEntries(el.attrs.map((x) => [x.name, x.value]))
    const props = jsxProps(attrs)
    if (attrs.style && !node.dynamic?.length)
      try {
        const st = styleDecls(
          css.parse('x{' + attrs.style + '}').first.nodes.filter((x) => x.type === 'decl'),
        )
        if (Object.keys(st).length) props.style = st
      } catch {}
    const open =
      '<' +
      el.tagName +
      Object.entries(props)
        .map(([k, v]) => ' ' + k + '={' + JSON.stringify(v) + '}')
        .join('')
    const content = el.childNodes.map(emit).join('')
    return content ? open + '>' + content + '</' + el.tagName + '>' : open + ' />'
  }
  const code = tree.childNodes.map(emit).join('')
  if (!code) return null
  const test = ts.createSourceFile(
    'snippet.tsx',
    'const x=(<>' + code + '</>)',
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  return test.parseDiagnostics.length ? null : code
}
function hintFor(property, ref) {
  const [kind, prop] = property.split('.')
  if (kind === 'rect') return ['x', 'y', 'width', 'height'][prop] + ' — inspect parent layout'
  if (kind === 'relative') return 'parent padding / gap / alignment'
  if (kind === 'icons') return 'SVG viewBox / path / strokeWidth / icon slot'
  if (kind === 'texts') return 'text child: font, lineHeight, padding, baseline'
  if (kind === 'pseudo') return 'selector ::' + prop + ' (CSS)'
  if (kind === 'motion') return 'CSS ' + prop + ' / keyframes'
  if (!['layout', 'font', 'paint'].includes(kind)) return ''
  return JSON.stringify({ [prop]: ref })
}
function pickSnapshot(run, side, scene, state) {
  const r = run.m.results.find((r) => r.side === side && r.scene === scene && r.state === state)
  if (!r || r.status !== 'captured') return null
  const data = read(path.join(run.dir, safe(r.raw)), r.digest)
  return data.frames.flatMap((f) => f.rows)
}
function cssDeclarations(idx, hints, node) {
  const own = (node?.inline || []).map((v) => ({ ...v, selector: 'inline', context: [] }))
  return own.concat(
    hints.slice(0, 16).flatMap((h) => {
      const r = idx.rules[h.i]
      return r.declarations.map((d) => ({ ...d, selector: r.raw, context: r.context }))
    }),
  )
}
function compose(idx, row, filter) {
  const c = candidates(idx, row, filter)
  const links = selectorHints(idx, c.best, row)
  const decls = cssDeclarations(idx, links, c.best)
  const vars = new Set(
    decls.flatMap((d) => Array.from(String(d.value).matchAll(/var\(\s*(--[\w-]+)/g), (m) => m[1])),
  )
  return {
    match: c,
    cssCandidates: links,
    decls,
    variables: idx.tokens.filter((t) => vars.has(t.prop)),
    props: c.best && idx.mode === 'html' ? jsxProps(c.best.attrs) : null,
  }
}
export function mapSources(file, out) {
  const plan = read(file),
    base = path.dirname(path.resolve(file))
  const html = buildIndex(plan.html, base, 'html'),
    react = buildIndex(plan.react, base, 'react')
  let run
  if (plan.run) {
    const dir = path.resolve(base, plan.run),
      m = contract(dir)
    if (!m.sides.includes(plan.side) || plan.side === m.reference)
      throw Error('Unknown implementation')
    run = { dir, m }
  }
  if (plan.documentHash && !html.files.some((f) => f.sha256 === plan.documentHash))
    throw Error('Reference source version mismatch')
  if (plan.reactHashes) {
    const checks = read(path.resolve(base, plan.reactHashes)).files
    if (!checks || !Object.keys(checks).length) throw Error('Empty component hash inventory')
    for (const [file, digest] of Object.entries(checks)) {
      const matches = react.files.filter((f) => f.file === file || f.file.endsWith('/' + file))
      if (matches.length !== 1 || matches[0].sha256 !== digest)
        throw Error('Component source version mismatch: ' + file)
    }
  }
  const targets = plan.targets ?? (run ? [] : autoBindings(html, react))
  mkdir(out)
  const result = {
    sourceOnly: !run,
    htmlFiles: html.files.length,
    reactFiles: react.files.length,
    htmlNodes: html.nodes.length,
    jsxNodes: react.nodes.length,
    htmlRules: html.rules.length,
    reactRules: react.rules.length,
    warnings: html.warnings.length + react.warnings.length,
    objects: 0,
    both: 0,
    ambiguous: 0,
    missing: 0,
    unverified: 0,
  }
  const mapping = [
    [
      '页面',
      '状态',
      '对象',
      'HTML 位置',
      'HTML 标记',
      'React 位置',
      '所属组件',
      'JSX',
      '组件库',
      '参考定位',
      '实现定位',
      '证据文件',
    ],
  ]
  const fields = [
    [
      '页面',
      '状态',
      '对象',
      '差异属性',
      '参考实测',
      '实现实测',
      'React 属性或核查位置',
      'HTML 位置',
      'React 位置',
      '定位线索',
    ],
  ]
  const rules = [
    ['侧', '文件位置', '选择器', '条件', 'CSS 属性', '声明值', 'React 键', '!important'],
  ]
  for (const idx of [html, react]) {
    write(path.join(out, idx.mode + '.json.gz'), idx)
    for (const rule of idx.rules)
      for (const d of rule.declarations)
        rules.push([
          idx.mode,
          at(d),
          rule.raw,
          rule.context,
          d.prop,
          d.value,
          reactKey(d.prop),
          d.important,
        ])
  }
  const warnings = [...html.warnings, ...react.warnings]
  const snippets = new Map()
  const staticRows = [
    [
      '场景',
      '状态',
      '对象',
      'React 样式键',
      '原型声明',
      '等价 React 值',
      '实现声明',
      '原型声明位置',
      '实现声明位置',
      '说明',
    ],
  ]
  const semantics = [['场景', '状态', '对象', '绘制层', '原型计算值', '项目计算值', '结果']]
  let declarationChanges = 0
  const styleCache = new Map()
  function styleOf(index, obj) {
    if (!obj.match.best) return {}
    if (!styleCache.has(obj.match.best)) styleCache.set(obj.match.best, staticStyles(index, obj))
    return styleCache.get(obj.match.best)
  }

  const transfer = [
    [
      '对象',
      '原型位置',
      '原型标签',
      'React 位置',
      '目标组件',
      'HTML 动态表达式',
      'React 属性或事件',
      '保留事件',
      'JSX 结构示例',
      '命中方式',
    ],
  ]

  const seen = new Set()
  const snapshots = run
    ? run.m.results.filter((r) => r.side === plan.side)
    : [{ scene: 'static', state: 'default' }]
  const reportDir =
    run &&
    (plan.reportDir
      ? path.resolve(base, plan.reportDir)
      : path.join(run.dir, 'reports', safe(plan.side)))
  const changes = run ? read(path.join(reportDir, 'summary.json')) : null
  if (run && (changes.planHash !== run.m.planHash || changes.side !== plan.side))
    throw Error('Evidence mismatch')
  for (const job of snapshots) {
    const { scene, state } = job
    const section = changes?.scenes.find((s) => s.scene === scene && s.state === state)
    if (run && (!section || section.blocked)) {
      warnings.push({ scene, state, reason: 'blocked scene' })
      result.unverified++
      continue
    }
    if (run) {
      const ref = run.m.results.find(
        (r) => r.scene === scene && r.state === state && r.side === run.m.reference,
      )
      if (
        !ref ||
        ref.digest !== section.baseDigest ||
        job.imageHash !== section.implementationImage ||
        job.raw !== section.impl ||
        !section.digest
      )
        throw Error('Snapshot mismatch')
    }
    const detail = section ? read(path.join(reportDir, safe(section.file)), section.digest) : null
    const active = targets.filter(
      (t) => (!t.scene || t.scene === scene) && (!t.state || t.state === state),
    )
    const automatic =
      detail && plan.auto !== false
        ? detail.pairs
            .filter((p) => p.id.startsWith('@') || plan.auto === 'all')
            .filter((p) => !active.some((t) => t.id === p.id))
            .map((p) => ({ id: p.id }))
        : []
    if (!active.length && !automatic.length) continue
    const left = run ? pickSnapshot(run, run.m.reference, scene, state) : null,
      right = run ? pickSnapshot(run, plan.side, scene, state) : null
    const rows = [left, right].map((list) => new Map(list?.map((v) => [v.id, v])))
    const pairs = new Map(detail?.pairs.map((p) => [p.id, p]))
    const obs = new Map()
    for (const r of detail?.rows || []) {
      if (!obs.has(r.id)) obs.set(r.id, [])
      obs.get(r.id).push(r)
    }
    const records = []
    for (const target of [...active, ...automatic]) {
      if (!target.id || typeof target.id !== 'string') throw Error('Missing object id')
      const key = JSON.stringify([scene, state, target.id])
      if (seen.has(key)) throw Error('Duplicate source binding ' + key)
      seen.add(key)
      const p = pairs.get(target.id)
      const [a, b] = rows.map((map, i) => (p?.ids[i].length === 1 ? map.get(p.ids[i][0]) : null))
      const source = compose(html, a, target.html),
        destination = compose(react, b, target.react)
      const l = source.match.best,
        r = destination.match.best
      const basis = run
        ? [p?.status || 'unbound', p?.unstable ? 'moving' : '', a?.path, b?.path]
        : ['static']
      const id = [scene, state, target.id],
        record = { id, source, destination, basis, actual: run ? [a, b] : null, jsx: jsxSketch(l) }
      if (l && r) {
        const sourceStyle = styleOf(html, source),
          reactStyle = styleOf(react, destination)
        record.staticStyles = { reference: sourceStyle, implementation: reactStyle }
        for (const prop of new Set([...Object.keys(sourceStyle), ...Object.keys(reactStyle)])) {
          const left = sourceStyle[prop],
            right = reactStyle[prop],
            note = expressionHint(left, right)
          if (note !== '数值或表示相同') declarationChanges++
          staticRows.push([
            ...id,
            prop,
            left?.value,
            reactValue(prop, left?.value),
            right?.value,
            at(left),
            at(right),
            note,
          ])
        }
      }
      if (a && b) {
        const color = (e) =>
          e.pseudo.placeholder?.color ??
          e.texts.find((t) => t.label === e.label)?.font.color ??
          e.font.color
        const decorations = (e) =>
          [...(e.pseudo.marks || []), e.pseudo.before, e.pseudo.after]
            .filter(
              (v) =>
                v &&
                v.width &&
                v.height &&
                v.width !== '0px' &&
                v.height !== '0px' &&
                v.backgroundColor !== 'rgba(0, 0, 0, 0)',
            )
            .map((v) =>
              Object.fromEntries(
                [
                  'width',
                  'height',
                  'right',
                  'top',
                  'borderRadius',
                  'borderWidth',
                  'borderColor',
                  'backgroundColor',
                  'opacity',
                ].map((k) => [k, v[k]]),
              ),
            )
        for (const [layer, extract] of [
          ['文字或占位符', color],
          ['装饰标记', decorations],
        ]) {
          const x = extract(a),
            y = extract(b)
          if (layer === '装饰标记' && !x.length && !y.length) continue
          semantics.push([
            ...id,
            layer,
            x,
            y,
            p.unstable
              ? '动态待核'
              : JSON.stringify(x) === JSON.stringify(y)
                ? '该层属性相同'
                : '不同',
          ])
        }
      }
      const link = 'objects/' + (job.serial ?? 0) + '.json.gz'
      if (l && r) {
        const fragment = record.jsx
        if (fragment && !snippets.has(fragment))
          snippets.set(fragment, 'Example' + (snippets.size + 1))
        transfer.push([
          target.id,
          at(l),
          l.tag,
          at(r),
          r.tag,
          l.dynamic || [],
          r.attrs,
          r.events,
          fragment ? snippets.get(fragment) : '',
          'source candidates',
        ])
      }
      records.push(record)
      result.objects++
      if (l && r) result.both++
      else if (source.match.status === 'ambiguous' || destination.match.status === 'ambiguous')
        result.ambiguous++
      else result.missing++
      if (run && (!a || !b || p.unstable)) result.unverified++
      mapping.push([
        ...id,
        at(l),
        l?.tag,
        at(r),
        r?.component,
        r?.tag,
        r?.module,
        source.match.status,
        destination.match.status,
        link,
      ])
      for (const delta of obs.get(target.id) || []) {
        if (delta.type === 'pixels') continue
        fields.push([
          ...id,
          delta.field,
          delta.x,
          delta.y,
          hintFor(delta.field, delta.x),
          at(l),
          at(r),
          basis[0],
        ])
      }
    }
    write(path.join(out, 'objects', (job.serial ?? 0) + '.json.gz'), records)
  }
  for (const t of targets)
    if (
      ![...seen].some((k) => {
        const [s, p, id] = JSON.parse(k)
        return id === t.id && (!t.scene || t.scene === s) && (!t.state || t.state === p)
      })
    ) {
      warnings.push({ id: t.id, reason: 'target outside captured scenes' })
      result.unverified++
    }
  tsv(path.join(out, 'mapping.tsv'), mapping)
  tsv(path.join(out, 'fields.tsv'), fields)
  tsv(path.join(out, 'declarations.tsv'), rules)
  result.declarationChanges = declarationChanges
  tsv(path.join(out, 'style-map.tsv'), staticRows)
  tsv(path.join(out, 'surface.tsv'), semantics)
  tsv(path.join(out, 'transfer.tsv'), transfer)
  const code = [...snippets]
    .map(([fragment, name]) => 'export const ' + name + ' = () => (<> ' + fragment + ' </>);')
    .join('\n')
  const valid = ts.createSourceFile(
    'reference.tsx',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  if (valid.parseDiagnostics.length) throw Error('Invalid generated TSX')
  fs.writeFileSync(path.join(out, 'reference.tsx'), code + '\n', { flag: 'wx' })
  result.warnings = warnings.length
  write(path.join(out, 'warnings.json'), warnings)
  write(path.join(out, 'summary.json'), {
    ...result,
    config: hash(fs.readFileSync(file)),
    run: run?.m.planHash,
  })
  console.log(JSON.stringify(result))
  return !result.objects ||
    result.warnings ||
    result.missing ||
    result.ambiguous ||
    result.unverified
    ? 2
    : fields.length > 1 || declarationChanges
      ? 1
      : 0
}

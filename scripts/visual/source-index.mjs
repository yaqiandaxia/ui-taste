// Static parsing only. Never import application modules or evaluate template expressions.
import fs from 'node:fs'
import path from 'node:path'
import { dependency } from './deps.mjs'
import { hash } from './io.mjs'
const ts = dependency('typescript'),
  html = dependency('parse5'),
  css = dependency('postcss'),
  selectors = dependency('postcss-selector-parser')
const compact = (t) =>
  String(t ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const short = (v) => (v.length > 800 ? '[long literal ' + v.length + ']' : v)
const skip = new Set(['node_modules', '.git', '.cache', 'coverage', 'dist', 'build', '.next'])
function* files(p, explicit = true) {
  const stat = fs.lstatSync(p)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    for (const file of fs.readdirSync(p).sort())
      if (!skip.has(file)) yield* files(path.join(p, file), false)
  } else if (stat.isFile() && (explicit || /\.(html?|css|[cm]?[jt]sx?)$/i.test(p)) && !/\.d\.ts$/.test(p))
    yield p
}
export const reactKey = (name) =>
  name.startsWith('--')
    ? name
    : name.replace(/^-ms-/, 'ms-').replace(/-([a-z])/g, (_, c) => c.toUpperCase())
const attrMap = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  maxlength: 'maxLength',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  autocomplete: 'autoComplete',
  autofocus: 'autoFocus',
  crossorigin: 'crossOrigin',
  srcset: 'srcSet',
  contenteditable: 'contentEditable',
  spellcheck: 'spellCheck',
  datetime: 'dateTime',
  viewbox: 'viewBox',
}
const boolean = new Set([
  'disabled',
  'checked',
  'selected',
  'required',
  'readonly',
  'autofocus',
  'multiple',
  'hidden',
  'open',
  'controls',
  'muted',
])
const omitted = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'foreignObject',
])
export function jsxProps(attrs) {
  const out = Object.create(null)
  for (const [k, v] of Object.entries(attrs)) {
    if (
      /^on/i.test(k) ||
      [
        'srcdoc',
        'ref',
        'key',
        'dangerouslySetInnerHTML',
        'action',
        'formaction',
        'srcset',
        'src',
        'href',
        'xlink:href',
        'poster',
        'style',
      ].includes(k) ||
      typeof v !== 'string' ||
      /\{\{|\$\{|\[long literal/.test(v)
    )
      continue
    const name = attrMap[k] || (/^(aria-|data-)/.test(k) ? k : reactKey(k))
    if (!/^[a-zA-Z][\w-]*$/.test(name)) continue
    out[name] = boolean.has(k) ? true : v
  }
  return out
}
function makeLocation(file, src) {
  const starts = [0]
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1)
  return (at) => {
    let l = 0,
      r = starts.length
    while (l + 1 < r) {
      const m = (l + r) >> 1
      if (starts[m] <= at) l = m
      else r = m
    }
    return { file, line: l + 1, column: at - starts[l] + 1 }
  }
}
function selectorsOf(rule) {
  const result = []
  try {
    selectors((list) =>
      list.each((selector) => {
        const parts = [],
          context = []
        selector.each((t) => {
          if (t.type === 'combinator') {
            context.push(...parts.splice(0))
            return
          }
          if (['class', 'id', 'tag'].includes(t.type)) parts.push([t.type, t.value])
        })
        result.push({ selector: selector.toString().trim(), right: parts, context })
      }),
    ).processSync(rule)
  } catch {}
  return result
}
function staticValue(e) {
  if (!e) return true
  if (ts.isStringLiteralLike(e)) return short(e.text)
  if (ts.isNumericLiteral(e)) return Number(e.text)
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword)
    return e.kind === ts.SyntaxKind.TrueKeyword
  return { expression: short(e.getText()) }
}
function owner(n) {
  for (let p = n.parent; p; p = p.parent) {
    if (
      (ts.isFunctionDeclaration(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isVariableDeclaration(p) ||
        ts.isClassDeclaration(p)) &&
      p.name
    )
      return p.name.getText()
  }
  return null
}
export function buildIndex(inputs, base, mode) {
  if (!Array.isArray(inputs) || !inputs.length) throw Error('Missing source inputs: ' + mode)
  const idx = { mode, files: [], nodes: [], rules: [], tokens: [], warnings: [] }
  const seen = new Set()
  for (const input of inputs)
    for (const file of files(path.resolve(base, input))) {
      if (seen.has(file)) continue
      seen.add(file)
      const src = fs.readFileSync(file, 'utf8'),
        name = path.relative(base, file)
      const loc = makeLocation(name, src)
      idx.files.push({ file: name, sha256: hash(src) })
      let embedded = 0
      function stylesheet(text, offset, origin, inline = false, position = null) {
        const locate = (i) => (position ? position(i) : loc(offset + i))
        const decls = []
        try {
          const tree = css.parse(inline ? 'x{' + text + '}' : text, { from: name })
          tree.walkRules((rule) => {
            const context = []
            for (let p = rule.parent; p; p = p.parent)
              if (p.type === 'atrule') context.unshift('@' + p.name + ' ' + p.params)
            const declarations = rule.nodes
              .filter((n) => n.type === 'decl')
              .map((d) => ({
                prop: d.prop,
                value: short(d.value),
                important: !!d.important,
                ...locate(Math.max(0, d.source.start.offset - (inline ? 2 : 0))),
              }))
            if (inline) {
              decls.push(...declarations)
              return
            }
            if (!declarations.length) return
            if (rule.selector.length > 5000) {
              idx.warnings.push({ ...locate(rule.source.start.offset), reason: 'oversize selector' })
              return
            }
            const selectors = selectorsOf(rule.selector)
            idx.rules.push({
              ...locate(rule.source.start.offset),
              origin,
              context,
              selectors,
              raw: rule.selector,
              declarations,
            })
            for (const d of declarations)
              if (d.prop.startsWith('--')) idx.tokens.push({ ...d, context, selector: rule.selector })
          })
        } catch (e) {
          idx.warnings.push({
            ...loc(offset),
            reason: 'CSS parse error: ' + String(e.reason || e.message).slice(0, 160),
          })
        }
        return decls
      }
      function markup(text, offset = 0, origin = 'html', depth = 0, virtual = false, holes = []) {
        if (depth > 3 || embedded > 1500) {
          idx.warnings.push({ ...loc(offset), reason: 'Embedded document limit reached' })
          return
        }
        if (depth) embedded++
        const document = html.parseFragment(text, { sourceCodeLocationInfo: true })
        const rootLocation = virtual ? makeLocation(origin, text) : null
        const location = (pos) =>
          virtual ? { ...loc(offset), embedded: rootLocation(pos) } : loc(offset + pos)
        function visit(n, anc = []) {
          const tag = n.tagName,
            locationInfo = n.sourceCodeLocation
          const content = n.childNodes || []
          const body = content
            .filter((c) => c.nodeName === '#text')
            .map((c) => c.value)
            .join(' ')
          if (tag === 'style' || tag === 'script') {
            const start = locationInfo?.startTag?.endOffset ?? 0
            if (tag === 'style')
              stylesheet(body, offset + start, origin, false, virtual ? (i) => location(start + i) : null)
            else if (body.trim() && depth < 2)
              javascript(
                body,
                virtual ? offset : offset + start,
                depth + 1,
                false,
                virtual ? (x) => location(start + x) : null,
              )
            return
          }
          let node
          if (tag && locationInfo?.startTag && !omitted.has(tag)) {
            const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, short(a.value)]))
            const inline = attrs.style
              ? stylesheet(
                  attrs.style,
                  virtual ? offset : offset + (locationInfo.attrs?.style?.startOffset || 0),
                  origin,
                  true,
                )
              : []
            node = {
              ...location(locationInfo.startTag.startOffset),
              tag,
              attrs,
              inline,
              text: short(compact(body)),
              origin,
              parents: anc.slice(-6),
              events: Object.keys(attrs).filter((k) => /^on/i.test(k)),
            }
            const start = locationInfo.startOffset,
              end = locationInfo.endOffset
            node.fragment = short(text.slice(start, end))
            node.dynamic = holes.filter((h) => h.start >= start && h.start < end).map((h) => h.code)
            if (node.dynamic.length && node.fragment.length === end - start) {
              let fragment = node.fragment
              for (const h of holes
                .filter((h) => h.start >= locationInfo.startTag.endOffset && h.start < end)
                .sort((a, b) => b.start - a.start)) {
                const i = h.start - start
                fragment = fragment.slice(0, i) + '<!--dynamic-->' + fragment.slice(h.end - start)
              }
              node.fragment = fragment
            }
            if (holes.length && node.dynamic.length)
              node.sourceFragment = short(src.slice(offset + start, offset + end))
            idx.nodes.push(node)
          }
          const lineage = node
            ? [...anc, { tag, classes: node.attrs.class || '', id: node.attrs.id || '' }]
            : anc
          for (const c of content) visit(c, lineage)
          if (n.content) visit(n.content, lineage)
        }
        visit(document)
      }
      function javascript(text, offset, depth, jsx, virtualLocation = null) {
        const where = (x) => (virtualLocation ? virtualLocation(x) : loc(offset + x))
        const sf = ts.createSourceFile(
          name,
          text,
          ts.ScriptTarget.Latest,
          true,
          jsx && !/\.[cm]?ts$/i.test(name) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        )
        for (const diag of sf.parseDiagnostics.slice(0, 8))
          idx.warnings.push({
            ...loc(offset + diag.start),
            reason: 'JS parse: ' + ts.flattenDiagnosticMessageText(diag.messageText, ' '),
          })
        const imports = new Map()
        for (const s of sf.statements) {
          if (!ts.isImportDeclaration(s) || !s.importClause) continue
          const ic = s.importClause,
            mod = s.moduleSpecifier.text
          if (ic.name) imports.set(ic.name.text, mod)
          if (ic.namedBindings && ts.isNamedImports(ic.namedBindings))
            for (const part of ic.namedBindings.elements) imports.set(part.name.text, mod)
        }
        const created = new Map()
        function variable(node, id) {
          let scope = node.parent
          while (scope && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent
          return (scope?.pos ?? 0) + '/' + id
        }
        function walk(n) {
          if (
            !jsx &&
            ts.isVariableDeclaration(n) &&
            ts.isIdentifier(n.name) &&
            n.initializer &&
            ts.isCallExpression(n.initializer) &&
            n.initializer.expression.getText() === 'document.createElement' &&
            ts.isStringLiteralLike(n.initializer.arguments[0] || {})
          ) {
            const tag = n.initializer.arguments[0].text
            const node = {
              ...where(n.getStart()),
              origin: 'createElement',
              tag,
              attrs: Object.create(null),
              text: '',
              parents: [],
              inline: [],
              events: [],
              component: owner(n.parent),
              variable: n.name.text,
              fragment: '<' + tag + '></' + tag + '>',
            }
            created.set(variable(n, n.name.text), node)
            idx.nodes.push(node)
          }
          if (
            !jsx &&
            ts.isBinaryExpression(n) &&
            n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(n.left)
          ) {
            const dest = created.get(variable(n, n.left.expression.getText()))
            if (dest) {
              const k = n.left.name.text,
                value = staticValue(n.right)
              if (k === 'className' || k === 'id') dest.attrs[k === 'className' ? 'class' : k] = value
              else if (k === 'textContent' && typeof value === 'string') dest.text = value
              else if (
                k === 'innerHTML' &&
                typeof value === 'string' &&
                !value.startsWith('[long literal')
              ) {
                const first = idx.nodes.length
                markup(value, offset + n.right.getStart() + 1, 'innerHTML', depth + 1)
                for (const child of idx.nodes.slice(first)) {
                  child.parents.unshift({
                    tag: dest.tag,
                    classes: dest.attrs.class || '',
                    id: dest.attrs.id || '',
                  })
                  if (virtualLocation) Object.assign(child, where(n.right.getStart()))
                }
                dest.fragment =
                  '<' +
                  dest.tag +
                  ' class="' +
                  String(dest.attrs.class || '').replaceAll('"', '&quot;') +
                  '">' +
                  value +
                  '</' +
                  dest.tag +
                  '>'
              } else if (/^on/.test(k)) dest.events.push(k)
            }
          }
          if (!jsx && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
            const dest = created.get(variable(n, n.expression.expression.getText()))
            if (dest && n.expression.name.text === 'addEventListener' && n.arguments.length)
              dest.events.push(staticValue(n.arguments[0]))
            if (
              dest &&
              n.expression.name.text === 'setAttribute' &&
              n.arguments.length > 1 &&
              ts.isStringLiteralLike(n.arguments[0])
            )
              dest.attrs[n.arguments[0].text] = staticValue(n.arguments[1])
          }
          if (jsx && ts.isObjectLiteralExpression(n)) {
            const attrs = Object.create(null)
            for (const item of n.properties)
              if (ts.isPropertyAssignment(item))
                attrs[item.name.getText().replace(/^['"]|['"]$/g, '')] = staticValue(item.initializer)
            const title = attrs.title ?? attrs.header ?? attrs.label
            if (
              typeof title === 'string' &&
              ['dataIndex', 'accessorKey', 'field', 'render', 'width'].some((k) => k in attrs)
            ) {
              idx.nodes.push({
                ...where(n.getStart()),
                origin: 'column-config',
                tag: 'column',
                attrs,
                inline: [],
                parents: [],
                events: [],
                component: owner(n),
                text: title,
                fragment: short(n.getText()),
              })
            }
          }

          if (jsx && (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n))) {
            const tag = n.tagName.getText(),
              attrs = Object.create(null),
              inline = [],
              spreads = []
            for (const attr of n.attributes.properties) {
              if (ts.isJsxSpreadAttribute(attr)) {
                spreads.push(short(attr.expression.getText()))
                continue
              }
              const k = attr.name.getText(),
                value =
                  attr.initializer && ts.isJsxExpression(attr.initializer)
                    ? attr.initializer.expression
                    : attr.initializer
              attrs[k] = staticValue(value)
              if (k === 'style' && value && ts.isObjectLiteralExpression(value))
                for (const prop of value.properties)
                  if (ts.isPropertyAssignment(prop))
                    inline.push({
                      ...loc(offset + prop.getStart()),
                      prop: prop.name.getText().replace(/^['"]|['"]$/g, ''),
                      value: staticValue(prop.initializer),
                    })
            }
            const t = ts.isJsxElement(n.parent)
              ? n.parent.children
                  .map((c) =>
                    ts.isJsxText(c)
                      ? c.text
                      : ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression)
                        ? c.expression.text
                        : '',
                  )
                  .join(' ')
              : ''
            const parents = []
            for (let a = n.parent?.parent; a && parents.length < 6; a = a.parent)
              if (ts.isJsxElement(a)) {
                const op = a.openingElement,
                  prop = op.attributes.properties.find((x) => x.name?.getText() === 'className')
                parents.unshift({ tag: op.tagName.getText(), classes: prop?.initializer?.text || '' })
              }
            idx.nodes.push({
              ...loc(offset + n.getStart()),
              tag,
              attrs,
              inline,
              spreads,
              parents,
              events: Object.keys(attrs).filter((x) => /^on[A-Z]/.test(x)),
              origin: 'jsx',
              component: owner(n),
              module: imports.get(tag.split('.')[0]),
              text: short(compact(t)),
              fragment: short(n.getText()),
            })
          }
          if (
            jsx &&
            ts.isPropertyAssignment(n) &&
            n.name &&
            n.initializer &&
            (ts.isStringLiteralLike(n.initializer) || ts.isNumericLiteral(n.initializer))
          ) {
            idx.tokens.push({
              ...loc(offset + n.getStart()),
              prop: n.name.getText(),
              value: staticValue(n.initializer),
              owner: owner(n),
            })
          }
          if (
            !jsx &&
            depth <= 3 &&
            !(
              n.parent &&
              ts.isBinaryExpression(n.parent) &&
              n.parent.left.getText().endsWith('.innerHTML') &&
              created.has(variable(n, n.parent.left.expression?.getText()))
            )
          ) {
            if (ts.isTemplateExpression(n)) {
              const start = n.getStart() + 1
              let fragment = text.slice(start, n.end - 1)
              if (/<[a-z][^>]*>/i.test(fragment)) {
                const holes = []
                for (const s of [...n.templateSpans].reverse()) {
                  const i = s.expression.pos - 2 - start,
                    j = s.literal.getStart() - start + 1
                  holes.push({ start: i, end: j, code: short(s.expression.getText()) })
                  fragment =
                    fragment.slice(0, i) + fragment.slice(i, j).replace(/[^\n]/g, ' ') + fragment.slice(j)
                }
                markup(fragment, offset + start, 'template', depth, false, holes)
              }
            } else if (ts.isStringLiteralLike(n) && /<[a-z][^>]*>/i.test(n.text)) {
              const start = n.getStart() + 1,
                raw = text.slice(start, n.end - 1)
              markup(
                n.text,
                offset + start,
                'literal:' + String(owner(n) || 'inline'),
                depth,
                raw !== n.text,
              )
            }
          }
          ts.forEachChild(n, walk)
        }
        walk(sf)
      }
      if (/\.css$/i.test(name)) stylesheet(src, 0, 'stylesheet')
      else if (/\.html?$/i.test(name)) markup(src)
      else javascript(src, 0, 1, mode === 'react')
    }
  if (!idx.files.length) throw Error('No files in ' + mode)
  return idx
}

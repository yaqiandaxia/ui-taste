// This closure runs in a browser frame. Do not rely on the caller's DOM or framework.
export function measure({ bindings, offset, frame, fullStyles }) {
  const clean = (t) =>
    String(t ?? '')
      .replace(/\s+/g, ' ')
      .trim()
  const box = (e) => {
    const b = e.getBoundingClientRect()
    return [b.x + offset[0], b.y + offset[1], b.width, b.height]
  }
  const style = (e, p) => getComputedStyle(e, p)
  const pick = (s, keys) => Object.fromEntries(keys.split(' ').map((k) => [k, s[k]]))
  const font =
    'fontFamily fontSize fontWeight fontStyle fontVariantNumeric lineHeight letterSpacing textAlign textDecorationLine textOverflow whiteSpace textShadow color'
  const paint =
    'backgroundColor backgroundImage borderRadius borderColor borderWidth borderStyle outline outlineOffset opacity boxShadow filter backdropFilter mixBlendMode clipPath maskImage visibility'
  const layout =
    'padding margin gap display alignItems justifyContent flexDirection verticalAlign boxSizing overflowX overflowY transform translate scale rotate'
  const timing =
    'transitionProperty transitionDuration transitionDelay transitionTimingFunction animationDuration animationDelay animationIterationCount animationTimingFunction animationDirection'
  const visual =
    'width height top right bottom left transform opacity color backgroundColor backgroundImage boxShadow borderRadius borderWidth borderColor display'
  const interactive =
    'button,input,select,textarea,a[href],summary,[role],label,[onclick],[tabindex],[contenteditable=true]'
  const structural =
    'th,td,h1,h2,h3,h4,h5,h6,nav,header,footer,main,dialog,table,form,img,svg,canvas,video,progress,details,iframe'
  const roots = [document],
    all = []
  for (const root of roots)
    for (const e of root.querySelectorAll('*')) {
      all.push(e)
      if (e.shadowRoot) roots.push(e.shadowRoot)
    }
  const ids = new Map(all.map((e, i) => [e, i]))
  const parent = (e) => e.parentElement || e.getRootNode()?.host
  const path = (e) => {
    const parts = []
    for (let n = e; n && parts.length < 8; n = parent(n)) {
      const s =
        n.localName +
        (n.id ? '#' + n.id : '') +
        Array.from(n.classList || [])
          .slice(0, 3)
          .map((c) => '.' + c)
          .join('')
      parts.unshift(s)
      if (n.id) break
    }
    return parts.join(' > ')
  }
  const text = (e) => clean(e.innerText ?? e.textContent)
  const visible = (e) => {
    const r = e.getBoundingClientRect()
    return (
      r.width > 0 &&
      r.height > 0 &&
      style(e).visibility === 'visible' &&
      (!e.checkVisibility || e.checkVisibility({ checkOpacity: true }))
    )
  }
  const named = (e) =>
    clean(
      e.getAttribute('aria-label') ||
        e.getAttribute('alt') ||
        e.getAttribute('title') ||
        e.getAttribute('placeholder') ||
        text(e),
    )
  const mapped = new Map(),
    inventory = [],
    targets = {}
  for (const [key, raw] of Object.entries(bindings || {})) {
    const q = typeof raw === 'string' ? { css: raw } : raw
    if (!q || (q.frame != null && frame !== q.frame)) continue
    let list = all.filter(
      (e) =>
        e.matches(q.css || '*') &&
        visible(e) &&
        (!q.within || e.closest(q.within)) &&
        (q.text == null || text(e) === q.text) &&
        (q.name == null || named(e) === q.name),
    )
    if (q.closest) list = [...new Set(list.map((el) => el.closest(q.closest)).filter(Boolean))]
    if (q.child) list = list.flatMap((e) => [...e.querySelectorAll(q.child)].filter(visible))
    if (q.nth != null) list = [list.at(q.nth)].filter(Boolean)
    targets[key] = list.length
    for (const [i, e] of list.entries()) {
      let discriminator = i
      if (q.keyBy) {
        if (!q.repeat) throw Error('keyBy needs repeat: ' + key)
        const spec = q.keyBy
        const owner = spec.closest ? e.closest(spec.closest) : e
        const nodes = spec.css ? owner?.querySelectorAll(spec.css) : [owner]
        if (!nodes || nodes.length !== 1 || !nodes[0])
          throw Error('Missing or ambiguous row key: ' + key)
        const value = clean(spec.attr ? nodes[0].getAttribute(spec.attr) : text(nodes[0]))
        if (!value) throw Error('Empty row key: ' + key)
        discriminator = 'key=' + encodeURIComponent(value)
      }
      const alias = q.repeat ? key + '[' + discriminator + ']' : key
      const labels = mapped.get(e) || []
      labels.push(alias)
      mapped.set(e, labels)
    }
  }
  const relative = (a, b) => [
    a[0] - b[0],
    a[1] - b[1],
    a[2],
    a[3],
    b[0] + b[2] - a[0] - a[2],
    b[1] + b[3] - a[1] - a[3],
  ]
  const pseudo = (e, name) => {
    const c = style(e, '::' + name)
    if (
      name !== 'placeholder' &&
      (c.content === 'none' || c.content === 'normal' || c.display === 'none')
    )
      return null
    return { ...pick(c, visual + ' ' + timing + ' ' + font), content: c.content }
  }
  const parts = (e, r) => {
    const a = [],
      w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!clean(n.data) || n.parentElement.closest('style,script,template,option')) continue
      const t = document.createRange()
      t.selectNodeContents(n)
      if (!t.getClientRects().length) continue
      a.push({
        label: clean(n.data),
        rect: relative(box(t), r),
        font: pick(style(n.parentElement), font),
      })
    }
    return a
  }
  const vector = (e, r) => {
    const c = style(e)
    return {
      rect: relative(box(e), r),
      viewBox: e.getAttribute('viewBox'),
      ...pick(c, 'opacity transform stroke strokeWidth fill color ' + timing),
      shapes: [
        ...e.querySelectorAll('path,rect,polygon,polyline,line,circle,ellipse,use,stop'),
      ].map((x) => ({
        kind: x.localName,
        ...Object.fromEntries(
          [...x.attributes]
            .filter((t) =>
              /^(d|x|y|cx|cy|x1|y1|x2|y2|r|rx|ry|width|height|points|offset|href)$/.test(t.name),
            )
            .map((t) => [t.name, t.value]),
        ),
        ...pick(
          style(x),
          'stroke strokeWidth strokeLinecap strokeLinejoin strokeDasharray strokeDashoffset fill opacity color stopColor stopOpacity transform',
        ),
      })),
    }
  }
  const styles = [],
    index = new Map()
  const intern = (c) => {
    if (!fullStyles) return null
    const raw = Object.fromEntries([...c].map((k) => [k, c.getPropertyValue(k)]))
    const key = JSON.stringify(raw)
    if (!index.has(key)) {
      index.set(key, styles.length)
      styles.push(raw)
    }
    return index.get(key)
  }
  // A native field may have no border of its own. Keep the ancestor chain
  // through the first visible frame, even for otherwise transparent wrappers.
  const fieldLayers = new Set()
  const framed = (c) =>
    c.boxShadow !== 'none' || c.borderWidth.split(' ').some((v) => parseFloat(v) > 0)
  for (const field of all) {
    if (!field.matches('input, textarea, select') || !visible(field) || framed(style(field)))
      continue
    const chain = []
    for (let n = parent(field); n && n.matches('span,div,label'); n = parent(n)) {
      const r = box(n),
        inner = box(field)
      if (r[2] > inner[2] * 2 || r[3] > inner[3] * 2) break
      chain.push(n)
      if (framed(style(n))) {
        if ([...n.querySelectorAll('input,textarea,select')].filter(visible).length === 1)
          for (const item of chain) fieldLayers.add(item)
        break
      }
    }
  }
  const rows = [],
    missing = []
  for (const e of all) {
    if (
      e.matches('script,style,link,meta,noscript,template,option,head,title') ||
      (e.parentElement?.closest('svg') && !e.matches('[role],[tabindex]'))
    )
      continue
    const tagged = mapped.has(e),
      control = e.matches(interactive),
      shape = e.matches(structural)
    const direct = Array.from(e.childNodes).some((n) => n.nodeType === 3 && clean(n.data))
    const s = style(e)
    const isClick = s.cursor === 'pointer' && parent(e) && style(parent(e)).cursor !== 'pointer'
    const before = pseudo(e, 'before'),
      after = pseudo(e, 'after')
    const ornament =
      e.childNodes.length === 0 && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && !control
    const decorated =
      before || after || ornament || s.backgroundImage !== 'none' || s.maskImage !== 'none'
    if (!tagged && !direct && !control && !shape && !isClick && !decorated && !fieldLayers.has(e))
      continue
    if (!visible(e)) {
      missing.push({
        path: path(e),
        tag: e.localName,
        role: e.role,
        display: s.display,
        visibility: s.visibility,
        opacity: s.opacity,
      })
      continue
    }
    const r = box(e),
      pr = parent(e),
      aliases = mapped.get(e) || []
    const layer = e.closest(
      '[role=dialog],dialog,[aria-modal=true],[popover]:popover-open,[role=menu],[role=listbox],header,nav,footer,main',
    )
    const row = e.closest('tr,[role=row]'),
      cell = e.closest('td,th,[role=cell],[role=gridcell],[role=columnheader]')
    const header = cell?.closest('table')?.querySelector('thead')?.rows?.[0]?.cells?.[
      cell.cellIndex
    ]
    const label = clean(
      e.labels?.[0]?.innerText ||
        e.getAttribute('aria-label') ||
        e.getAttribute('placeholder') ||
        e.getAttribute('alt') ||
        e.getAttribute('title') ||
        text(e),
    ).slice(0, 240)
    const kind =
      e.getAttribute('role') ||
      {
        a: 'link',
        input: e.type,
        textarea: 'textbox',
        th: 'columnheader',
        td: 'cell',
        img: 'image',
      }[e.localName] ||
      (control || shape || isClick ? e.localName : direct ? 'text' : 'decoration')
    const region = layer?.getAttribute('role') || layer?.localName || 'body'
    const id = frame + ':' + ids.get(e)
    const scope = [
      region,
      header ? text(header) : '',
      row ? row.getAttribute('data-row-key') || text(row.cells?.[0] || row).slice(0, 64) : '',
      e.closest('fieldset')?.querySelector('legend')?.innerText || '',
    ]
    const x = r[0] - offset[0] + r[2] / 2,
      y = r[1] - offset[1] + r[3] / 2
    const hit = e.getRootNode().elementFromPoint?.(x, y)
    const rendered = tagged || control || isClick || e.matches('th,td,h1,h2,h3,h4,h5,h6') || direct
    const rich =
      rendered &&
      !e.matches(
        'table,[role=grid],[role=table],[role=row],nav,main,header,footer,form,[role=dialog],dialog',
      )
    const texts = rich ? parts(e, r) : []
    const svg =
      e.localName === 'svg' ? [e] : rich ? [...e.querySelectorAll('svg')].filter(visible) : []
    const adornments = {}
    if (before) adornments.before = before
    if (after) adornments.after = after
    if (e.matches('input:placeholder-shown,textarea:placeholder-shown'))
      adornments.placeholder = pseudo(e, 'placeholder')
    if (rich && e.matches('button,a,[role=button],label,[role=tab]')) {
      const marks = [...e.querySelectorAll('*')]
        .filter(
          (x) =>
            !x.closest('svg') &&
            x.childNodes.length === 0 &&
            visible(x) &&
            style(x).backgroundColor !== 'rgba(0, 0, 0, 0)',
        )
        .map((x) => ({ rect: relative(box(x), r), ...pick(style(x), visual) }))
      if (marks.length) adornments.marks = marks
    }
    const item = {
      id,
      motionId: globalThis[Symbol.for('visual-audit.motion.identity')]?.nodes.get(e),
      aliases,
      kind,
      scope,
      label,
      path: path(e),
      tag: e.localName,
      parentId: pr ? frame + ':' + ids.get(pr) : null,
      rect: r,
      relative: pr ? relative(r, box(pr)) : null,
      hit: !hit ? 'outside' : e === hit || e.contains(hit) ? 'self' : 'other',
      state: {
        disabled: e.matches(':disabled,[aria-disabled=true]'),
        checked: e.matches(':checked,[aria-checked=true]'),
        selected: e.matches('[aria-selected=true],[aria-current]:not([aria-current=false])'),
        expanded: e.getAttribute('aria-expanded'),
        focus: e === e.getRootNode().activeElement,
        keyboard: e.matches(':focus-visible'),
        hover: e.matches(CSS.escape(e.localName) + ':hover'),
        press: e.matches(CSS.escape(e.localName) + ':active'),
        cursor: s.cursor,
      },
      layout: pick(s, layout),
      font: pick(s, font),
      paint: pick(s, paint),
      motion: pick(s, timing),
      pseudo: adornments,
      icons: svg.map((g) => vector(g, r)),
      texts,
      styleIndex: intern(s),
    }
    if (e.matches('img'))
      item.image = {
        natural: [e.naturalWidth, e.naturalHeight],
        fit: s.objectFit,
        position: s.objectPosition,
      }
    if (e.matches('input,textarea') && e.type !== 'password') item.value = e.value
    if (e.matches('th,td')) item.col = e.cellIndex
    rows.push(item)
  }
  const rules = [],
    unreadable = []
  if (fullStyles)
    for (const sheet of document.styleSheets) {
      try {
        for (const rule of sheet.cssRules) rules.push(rule.cssText)
      } catch {
        unreadable.push(sheet.href?.split('?')[0] || 'inline')
      }
    }
  return {
    frame,
    offset,
    targets,
    rows,
    missing,
    styles,
    rules,
    unreadable,
    animations: document.getAnimations().map((a) => ({
      node: ids.get(a.effect?.target),
      pseudo: a.effect?.pseudoElement,
      name: a.animationName || a.transitionProperty,
      state: a.playState,
      timing: a.effect?.getTiming(),
      keyframes: a.effect?.getKeyframes(),
    })),
  }
}

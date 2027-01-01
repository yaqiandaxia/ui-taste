// Track actual elements rather than DOM indices: a carousel may insert a sibling between frames.
export function positions() {
  const identity = Symbol.for('visual-audit.motion.identity')
  const store = (globalThis[identity] ??= { nodes: new WeakMap(), next: 0 })
  const roots = [document],
    values = {}
  for (const root of roots) {
    const running = new Set(
      root
        .getAnimations?.()
        .filter((a) => a.playState === 'running')
        .map((a) => a.effect?.target) ?? [],
    )
    for (const e of root.querySelectorAll('*')) {
      if (e.shadowRoot) roots.push(e.shadowRoot)
      if (!store.nodes.has(e)) store.nodes.set(e, ++store.next)
      const r = e.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const c = getComputedStyle(e)
      values[store.nodes.get(e)] = [
        e.localName,
        running.has(e),
        r.x,
        r.y,
        r.width,
        r.height,
        c.opacity,
        c.transform,
        c.color,
        c.backgroundColor,
        Array.from(e.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.data)
          .join('')
          .slice(0, 200),
      ]
    }
  }
  return values
}
export function markMotion(frame, passes) {
  const moving = new Set()
  const byId = new Map(frame.rows.map((r) => [r.id, r]))
  const last = passes.at(-1)
  for (const row of frame.rows) {
    const id = row.motionId,
      end = last[id]
    if (
      !id ||
      !end ||
      end[0] !== row.tag ||
      end[1] ||
      passes.some((s) => JSON.stringify(s[id]) !== JSON.stringify(end))
    )
      moving.add(row.id)
  }
  for (const row of frame.rows) {
    let parent = row.parentId
    while (parent) {
      if (moving.has(parent)) {
        moving.add(row.id)
        break
      }
      parent = byId.get(parent)?.parentId
    }
  }
  for (const r of frame.rows) if (moving.has(r.id)) r.unstable = true
  frame.motionSamples = Array.from(moving, (id) => ({
    id,
    values: passes.map((s) => s[byId.get(id).motionId]),
  }))
  return moving.size
}

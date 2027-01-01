// Project child paint onto its unique owning control using parent IDs, never screen proximity.
export function annotate(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const children = new Map()
  for (const child of rows) {
    if (!children.has(child.parentId)) children.set(child.parentId, [])
    children.get(child.parentId).push(child)
  }
  for (const owner of rows) {
    if (
      !owner.aliases.length &&
      !['button', 'link', 'tab', 'combobox', 'columnheader', 'cell', 'input', 'menuitem'].includes(
        owner.kind,
      )
    )
      continue
    const details = {
      renderedColor:
        owner.pseudo.placeholder?.color ||
        owner.texts.find((t) => t.label === owner.label)?.font.color ||
        owner.font.color,
    }
    if (owner.icons.length) {
      const direct = (children.get(owner.id) || []).filter((c) => c.tag === 'svg')
      if (direct.length === owner.icons.length) details.iconMotion = direct.map((c) => c.motion)
      const text = owner.texts.find((t) => t.label === owner.label) || owner.texts[0]
      if (text)
        details.spacing = owner.icons.map((g) => {
          const [x, y, w, h] = g.rect,
            [tx, ty, tw, th] = text.rect
          return {
            side: x < tx ? 'leading' : 'trailing',
            horizontalGap: x < tx ? tx - x - w : x - tx - tw,
            centerY: y + h / 2 - ty - th / 2,
          }
        })
    }
    const decorators = (children.get(owner.id) || []).filter((c) => Object.keys(c.pseudo).length)
    if (decorators.length) details.decorations = decorators.map((c) => c.pseudo)
    if (owner.kind === 'columnheader' && owner.col != null) {
      const parent = byId.get(owner.parentId)
      details.column = {
        leftFromRow: owner.rect[0] - (parent?.rect[0] ?? owner.rect[0] - owner.relative[0]),
        width: owner.rect[2],
      }
    }
    if (Object.keys(details).length) owner.parts = details
  }
  return rows
}

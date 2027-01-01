import fs from 'node:fs'
import path from 'node:path'
import { read, write, hash, safe, tsv, mkdir, unique } from './io.mjs'
const identity = (r) => JSON.stringify([r.scene, r.state, r.id, r.field])
const names = {
  content: '内容或样本',
  behavior: '控件状态',
  motion: '过渡或动画',
  layout: '布局或内部间距',
  visual: '可见属性',
  'verify-layer': '命中层不同',
  'state-dependent': '状态不一致',
  'content-dependent': '内容可能影响布局',
  pixels: '局部成像',
  review: '单侧或歧义',
  dynamic: '动态对象',
}
export function attribute(report, out, rulesPath) {
  const m = read(path.join(report, 'summary.json')),
    rules = rulesPath ? read(rulesPath) : []
  if (!Array.isArray(rules)) throw Error('Decisions must be an array')
  unique(rules.map(identity), 'decision')
  const decisions = new Map()
  for (const r of rules) {
    if (
      !['business', 'data', 'technical', 'visual'].includes(r.kind) ||
      !r.reason?.trim() ||
      !r.evidence?.length ||
      typeof r.evidence !== 'string'
    )
      throw Error('Missing decision basis')
    if (![r.scene, r.state, r.id, r.field].every((v) => typeof v === 'string' && v))
      throw Error('Require exact scene, state, object and field')
    const p = path.resolve(path.dirname(rulesPath), r.evidence)
    if (!fs.statSync(p).isFile() || !fs.statSync(p).size) throw Error('Missing evidence')
    decisions.set(identity(r), { ...r, evidenceHash: hash(fs.readFileSync(p)) })
  }
  const summary = { blocked: 0, unresolved: 0, manual: 0, classes: {}, observations: 0 }
  const grouped = new Map(),
    detail = [
      [
        '场景',
        '状态',
        '对象',
        '属性',
        '原因候选',
        '定位线索',
        '依据',
        '原型值',
        '实现值',
        '原型ID',
        '实现ID',
        '证据索引',
      ],
    ]
  for (const s of m.scenes) {
    const page = read(path.join(report, safe(s.file)), s.digest)
    const pairs = new Map(page.pairs.map((p) => [p.id, p]))
    if (s.blocked) {
      summary.blocked++
      detail.push([s.scene, s.state, '@scene', '', '未进入', s.errors])
      continue
    }
    const evidence = page.rows.slice()
    if (s.pixels?.status === 'different')
      evidence.push({
        id: '@scene',
        field: 'pixels',
        x: 0,
        y: s.pixels.changed,
        type: 'pixels',
        cause: '整屏',
      })
    for (const r of evidence) {
      const token = identity({ ...r, scene: s.scene, state: s.state }),
        decision = decisions.get(token),
        p = pairs.get(r.id)
      if (decision) {
        if ((p?.status === 'ambiguous' || p?.unstable) && decision.kind !== 'visual')
          throw Error('Cannot exclude ambiguous or unstable observation')
        if (r.field === 'pixels' && decision.kind === 'technical')
          throw Error('Pixel mismatches cannot be declared equivalent')
        decisions.delete(token)
        summary.manual++
      }
      const label = decision?.kind || names[r.type] || r.type
      let cause = r.cause
      if (r.type === 'review') cause = r.cause === 'ambiguous' ? '同名或重复映射，需补上下文' : r.cause
      else if (p?.unstable) cause = '位置或动画在采样时仍变化'
      else if (r.type === 'pixels' && p?.sameGeometry) cause = '外框相同，核对内部绘制、叠层与字体'
      else if (r.field.startsWith('icons.') && p?.sameGeometry) cause = '外框相同，核对图元或图标槽'
      else if (r.field.startsWith('texts.') && p?.sameGeometry) cause = '外框相同，核对字面和包装层'
      else if (r.field.startsWith('pseudo.')) cause = '装饰、占位文字或状态伪元素'
      else if (r.field.startsWith('rect.') && p?.sameSize) cause = '整体位移，先检查祖先与滚动位置'
      if (!decision || decision.kind === 'visual') summary.unresolved++
      summary.observations++
      summary.classes[label] = (summary.classes[label] || 0) + 1
      const idx = detail.length + 1
      detail.push([
        s.scene,
        s.state,
        r.id,
        r.field,
        label,
        cause,
        decision?.reason || '',
        r.x,
        r.y,
        p?.ids[0],
        p?.ids[1],
        s.file,
      ])
      const signature = JSON.stringify([label, cause, r.field, r.x, r.y])
      if (!grouped.has(signature))
        grouped.set(signature, { label, cause, field: r.field, x: r.x, y: r.y, lines: [] })
      grouped.get(signature).lines.push(idx)
    }
  }
  if (decisions.size) throw Error('Stale or unmatched decisions: ' + decisions.size)
  mkdir(out)
  write(path.join(out, 'summary.json'), summary)
  if (rules.length)
    write(
      path.join(out, 'decisions.json'),
      rules.map((r) => ({
        ...r,
        evidenceHash: hash(fs.readFileSync(path.resolve(path.dirname(rulesPath), r.evidence))),
      })),
    )
  tsv(path.join(out, 'details.tsv'), detail)
  tsv(path.join(out, 'groups.tsv'), [
    ['次数', '类别', '线索', '属性', '参考', '实现', '明细行号'],
    ...[...grouped.values()]
      .sort((a, b) => b.lines.length - a.lines.length)
      .map((g) => [g.lines.length, g.label, g.cause, g.field, g.x, g.y, g.lines.join(',')]),
  ])
  console.log(JSON.stringify(summary))
  return summary.blocked || m.moving ? 2 : summary.observations ? 1 : 0
}

// Explain an earlier unmatched inventory without substituting a different run.
import path from 'node:path'
import { contract } from './compare.mjs'
import { align } from './align.mjs'
import { load, quality, surface } from './channels.mjs'
import { read, write, mkdir, tsv, unique } from './io.mjs'
const key = JSON.stringify
export function resolveNodes(dir, out, side, subset) {
  const m = contract(dir),
    scope = subset ? read(subset) : null
  if (side === m.reference || !m.sides.includes(side)) throw Error('Invalid side')
  if (subset && (!scope?.nodes?.length || scope.planHash !== m.planHash || scope.side !== side))
    throw Error('Different or empty inventory')
  const requested = new Map()
  for (const n of scope?.nodes || []) {
    const id = key([n.scene, n.state, n.side, n.node])
    if (requested.has(id)) throw Error('Duplicate request ' + id)
    requested.set(id, n)
  }
  const jobs = m.jobs.filter((j) => j.side === side)
  const id = (j) => key([j.scene, j.state])
  const refs = m.jobs.filter((j) => j.side === m.reference)
  unique(jobs.map(id), 'job')
  unique(refs.map(id), 'reference')
  const lookup = new Map(refs.map((j) => [id(j), j]))
  const result = {
    side,
    planHash: m.planHash,
    requested: scope?.nodes.length,
    processed: 0,
    blocked: 0,
    unique: 0,
    byBasis: {},
    byVisibility: {},
    byEvidence: {},
  }
  const lines = [
    [
      'scene',
      'state',
      'side',
      'node',
      'peer',
      'basis',
      'visibility',
      'region',
      'pixelsChanged',
      'group',
      'container',
      'oppositeContainer',
      'candidateCount',
      'nodePath',
      'peerPath',
      'label',
      'peerLabel',
    ],
  ]
  for (const j of jobs) {
    const base = lookup.get(id(j))
    if (!base || key(base.viewport) !== key(j.viewport)) throw Error('Reference mismatch')
    const [a, b] = [base, j].map((r) =>
      load(dir, { ...r, reference: m.reference }, m.results[r.serial]),
    )
    if (!a || !b) {
      result.blocked++
      continue
    }
    const { pairs, remaining } = align(a.rows, b.rows)
    const indexes = [a, b].map((v) => new Map(v.rows.map((r) => [r.id, r])))
    const links = [new Map(), new Map()]
    for (const { x, y, basis } of pairs) {
      links[0].set(x.id, { peer: y, basis })
      links[1].set(y.id, { peer: x, basis })
    }
    for (const u of remaining)
      links[Number(u.side === 'implementation')].set(u.r.id, { ...u, basis: u.cause })
    const { region } = surface(a.img, b.img)
    for (const [i, idx] of indexes.entries()) {
      const role = i ? 'implementation' : 'reference'
      for (const r of idx.values()) {
        const k = key([j.scene, j.state, role, r.id])
        if (scope && !requested.has(k)) continue
        const src = requested.get(k)
        const digest = (i ? b : a).d.imageHash
        if (
          scope &&
          (!src.digest || src.digest !== m.results[(i ? j : base).serial].digest || !digest)
        )
          throw Error('Snapshot receipt changed: ' + k)
        requested.delete(k)
        const { peer, basis, candidates, owner, ownerPeer, virtualPeer } = links[i].get(r.id)
        let container = owner,
          opposite = ownerPeer,
          group = virtualPeer ? 'virtual-row' : ownerPeer ? 'row' : null
        if (virtualPeer) {
          container = r.id
          opposite = virtualPeer
        }
        let p = idx.get(r.parentId)
        const seen = new Set()
        while (p && !group) {
          if (seen.has(p)) throw Error('Cyclic owner')
          seen.add(p)
          const link = links[i].get(p.id)
          if (link?.peer) {
            container = p.id
            opposite = link.peer.id
            group = 'ancestor'
          }
          p = idx.get(p.parentId)
        }
        const visibility = quality(r, region)
        const visible = visibility === 'visible'
        const evidence = visible
          ? region(r.rect)
            ? 'changed-at-location'
            : 'same-at-location'
          : 'unverified'
        const inc = (o, n) => (o[n] = (o[n] || 0) + 1)
        result.processed++
        if (peer) result.unique++
        inc(result.byBasis, basis)
        inc(result.byVisibility, visibility)
        inc(result.byEvidence, evidence)
        lines.push([
          j.scene,
          j.state,
          role,
          r.id,
          peer?.id,
          basis,
          visibility,
          evidence,
          visible ? region(r.rect) : null,
          group,
          container,
          opposite,
          candidates?.length,
          r.path,
          peer?.path,
          r.label,
          peer?.label,
        ])
      }
    }
  }
  if (requested.size || !result.processed)
    throw Error('Inventory contains unknown or blocked nodes: ' + requested.size)
  mkdir(out)
  tsv(path.join(out, 'resolution.tsv'), lines)
  write(path.join(out, 'summary.json'), result)
  console.log(JSON.stringify(result))
  return result.blocked || result.unique !== result.processed ? 2 : 0
}

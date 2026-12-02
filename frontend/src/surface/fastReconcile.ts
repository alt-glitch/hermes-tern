// Reference-equality fast path for `@stencil-hq/tern`'s view reconciler.
//
// `@stencil-hq/tern` 0.2.0 rebuilds every `Tree` node and deep-diffs every subtree on every
// `surface.render()` call, making typing and streaming scale O(total nodes) with transcript length
// (~10 ms/frame at 500 turns). Because TSX/builder `Node` objects are immutable once constructed
// and our transcript caches completed entries by reference, caching `Tree` per `(Node, id)` and
// short-circuiting `diff()` on `old === now || old.node === now.node` cuts unchanged-subtree work
// to O(1) while emitting the exact same frame ops.

import {
  type Children,
  flatten,
  FragmentNode,
  isTextKind,
  type Json,
  type JsonObject,
  jsonEqual,
  Node,
  type Op,
  type Region,
  REGIONS,
  type Renderable,
  rising,
  Span,
  Tree,
  View,
  ViewError,
  type ViewInput
} from '@stencil-hq/tern'

const treeCache = new WeakMap<Node, { id: string; tree: Tree }>()
const regionArrayCache = new WeakMap<readonly unknown[], { id: string; tree: Tree }>()

/** Structural `Tree` implementation built without re-walking cached child subtrees. */
class CachedTree {
  readonly id: string
  readonly node: Node
  readonly children: readonly Tree[]
  readonly props: JsonObject

  constructor(id: string, node: Node, children: readonly Tree[], props: JsonObject) {
    this.id = id
    this.node = node
    this.children = children
    this.props = props
  }

  get kind(): string {
    return this.node.kind
  }

  wire() {
    const out: { id: string; k: string; p?: JsonObject; c?: ReturnType<Tree['wire']>[] } = {
      id: this.id,
      k: this.kind
    }

    if (Object.keys(this.props).length > 0) {
      out.p = this.props
    }

    if (this.children.length > 0) {
      out.c = this.children.map(child => child.wire())
    }

    return out
  }
}

/** Builds (or reuses) the `Tree` for `node` at `id` without walking cached subtrees. */
export function buildTree(id: string, node: Node): Tree {
  const cached = treeCache.get(node)

  if (cached?.id === id) {
    return cached.tree
  }

  let props: JsonObject = node.props

  if (node.slots.length > 0) {
    const nextProps: Record<string, Json> = { ...node.props }

    for (const slot of node.slots) {
      nextProps[slot] = `${id}.${slot}`
    }

    props = nextProps
  }

  const seen = new Set<string>()
  const children: Tree[] = []

  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]

    if (!child) {
      continue
    }

    const key = child.props['key']
    const name = typeof key === 'string' ? key : typeof key === 'number' ? String(key) : String(i)
    const childId = `${id}.${name}`

    if (seen.has(childId)) {
      throw new ViewError(`${id}: duplicate child key ${JSON.stringify(name)}`)
    }

    seen.add(childId)
    children.push(buildTree(childId, child))
  }

  const built: Tree = new CachedTree(id, node, children, props)
  treeCache.set(node, { id, tree: built })

  return built
}

function column(children: readonly Children[]): Node {
  const nodes: Node[] = []

  for (const part of flatten(children)) {
    if (!(part instanceof Node)) {
      throw new ViewError('a region lists nodes; wrap text in a text node')
    }

    nodes.push(part)
  }

  return new Node('col', {}, nodes)
}

function regionRoot(region: Region): Node | undefined {
  if (region === null || region === undefined || typeof region === 'boolean') {
    return undefined
  }

  if (region instanceof Node && !(region instanceof FragmentNode)) {
    return region
  }

  return column([region])
}

function isViewInput(view: Renderable): view is ViewInput {
  return typeof view === 'object' && view !== null && !Array.isArray(view) && !(view instanceof Node) && !(view instanceof Span)
}

/** Builds a `View` reusing cached `Tree` subtrees for unchanged `Node` or region-array references. */
export function fastViewFrom(view: Renderable): View {
  if (view === null) {
    return new View()
  }

  const input: ViewInput = isViewInput(view) ? view : { main: column([view]) }

  return new View(
    REGIONS.map(name => {
      const region = input[name]

      if (Array.isArray(region)) {
        const cached = regionArrayCache.get(region)

        if (cached?.id === name) {
          return cached.tree
        }

        const root = regionRoot(region)

        if (!root) {
          return undefined
        }

        const tree = buildTree(name, root)
        regionArrayCache.set(region, { id: name, tree })

        return tree
      }

      const root = regionRoot(region)

      return root ? buildTree(name, root) : undefined
    })
  )
}

/** Diffs two `View`s into frame ops, skipping subtrees whose `Tree` or `Node` reference is identical. */
export function fastViewOps(oldView: View, nextView: View, surface: string): Op[] {
  const ops: Op[] = []

  for (let i = 0; i < REGIONS.length; i++) {
    const old = oldView.regions[i]
    const now = nextView.regions[i]

    if (old === now) {
      continue
    }

    if (old && !now) {
      ops.push(['del', old.id])
    } else if (!old && now) {
      ops.push(['add', now.id, surface, null, now.wire()])
    } else if (old && now && old.kind !== now.kind) {
      ops.push(['del', old.id])
      ops.push(['add', now.id, surface, null, now.wire()])
    } else if (old && now) {
      diffTree(old, now, ops)
    }
  }

  return ops
}

function diffTree(old: Tree, now: Tree, ops: Op[]): void {
  if (old === now || old.node === now.node) {
    return
  }

  const text = isTextKind(now.kind)

  if (old.props !== now.props) {
    const set: Record<string, Json> = {}
    let changed = false

    for (const key in now.props) {
      if (text && key === 'text') {
        continue
      }

      const value = now.props[key]

      if (value === undefined || jsonEqual(old.props[key], value)) {
        continue
      }

      set[key] = value
      changed = true
    }

    for (const key in old.props) {
      if (!(text && key === 'text') && !(key in now.props)) {
        set[key] = null
        changed = true
      }
    }

    if (changed) {
      ops.push(['set', now.id, set])
    }

    if (text) {
      const before = old.props['text']
      const after = now.props['text']

      if (!jsonEqual(before, after)) {
        if (typeof after === 'string') {
          if (typeof before === 'string' && before !== '' && after.startsWith(before)) {
            ops.push(['text', now.id, 'append', after.slice(before.length)])
          } else {
            ops.push(['text', now.id, 'replace', after])
          }
        } else {
          ops.push(['set', now.id, { text: null }])
        }
      }
    }
  }

  diffChildren(old, now, ops)
}

function diffChildren(old: Tree, now: Tree, ops: Op[]): void {
  if (old.children === now.children) {
    return
  }

  if (old.children.length === 0 && now.children.length === 0) {
    return
  }

  const before = new Map<string, { at: number; tree: Tree }>()

  for (let at = 0; at < old.children.length; at++) {
    const tree = old.children[at]

    if (tree) {
      before.set(tree.id, { at, tree })
    }
  }

  const kept = new Set<string>()

  for (const child of now.children) {
    kept.add(child.id)
  }

  for (const child of old.children) {
    if (!kept.has(child.id)) {
      ops.push(['del', child.id])
    }
  }

  const same: { at: number; was: number }[] = []

  for (let at = 0; at < now.children.length; at++) {
    const child = now.children[at]
    const o = child ? before.get(child.id) : undefined

    if (o && child && o.tree.kind === child.kind) {
      same.push({ at, was: o.at })
    }
  }

  const stay = new Set(rising(same.map(s => s.was)).map(k => same[k]?.at))
  let next: string | null = null

  for (let at = now.children.length - 1; at >= 0; at--) {
    const child = now.children[at]

    if (!child) {
      continue
    }

    const o = before.get(child.id)

    if (!o) {
      ops.push(['add', child.id, now.id, next, child.wire()])
    } else if (o.tree.kind !== child.kind) {
      ops.push(['del', child.id])
      ops.push(['add', child.id, now.id, next, child.wire()])
    } else {
      if (!stay.has(at)) {
        ops.push(['move', child.id, now.id, next])
      }

      diffTree(o.tree, child, ops)
    }

    next = child.id
  }
}

let installed = false

/** Wires the reference-equality fast path into `@stencil-hq/tern`'s `View` once per process. */
export function installFastReconcile() {
  if (installed) {
    return
  }

  installed = true
  View.from = fastViewFrom
  View.prototype.ops = function (this: View, next: View, surface: string): Op[] {
    return fastViewOps(this, next, surface)
  }
}

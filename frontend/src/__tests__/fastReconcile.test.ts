import { node, View, ViewError } from '@stencil-hq/tern'
import { describe, expect, it } from 'vitest'

import { fastViewFrom, fastViewOps } from '../surface/fastReconcile.js'

describe('fastReconcile', () => {
  it('reuses cached Tree subtrees for identical nodes and region arrays while matching stock View ops', () => {
    const kept = node('card', { key: 'a', role: 'omp.user' }, [node('md', { key: 'body', text: 'hello' })])
    const live1 = node('md', { key: 'live', text: 'hi' })
    const live2 = node('md', { key: 'live', text: 'hi there' })
    const added = node('text', { key: 'b', text: 'new' })

    const main1 = [kept, live1]
    const v1 = fastViewFrom({ main: main1 })
    const v1Again = fastViewFrom({ main: main1 })
    // Identical region array reuses the exact Tree root and emits zero ops.
    expect(v1Again.regions[0]).toBe(v1.regions[0])
    expect(fastViewOps(v1, v1Again, 'hermes')).toEqual([])

    const v2 = fastViewFrom({ main: [added, kept, live2] })
    // Unchanged child keeps its exact Tree instance even when siblings reorder/change.
    expect(v2.regions[0]?.children[1]).toBe(v1.regions[0]?.children[0])

    const fast = fastViewOps(v1, v2, 'hermes')
    const stock = View.from({ main: main1 }).ops(View.from({ main: [added, kept, live2] }), 'hermes')
    expect(fast).toEqual(stock)
  })

  it('still rejects duplicate sibling keys with ViewError', () => {
    const dup = [node('text', { key: 'x', text: '1' }), node('text', { key: 'x', text: '2' })]

    expect(() => fastViewFrom({ main: dup })).toThrow(ViewError)
  })
})

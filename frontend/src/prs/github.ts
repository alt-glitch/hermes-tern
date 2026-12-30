// What GitHub says of pull requests: title, state, checks and stack. It is read with the user's own
// `gh` by this process, because a pane attaches only to a gateway on its own computer: the chat, its
// folder and its `gh` login are all here, wherever the Tern window is. Without `gh`, a login or a
// network every read answers nothing.

import { execFile } from 'node:child_process'

import { type PrKey, prKey, stackKey, type StackKey } from '../core/ids.js'
import { parseJson, record } from '../wire/json.js'

import { type PrRef, prRef } from './links.js'

/** A pull request as GitHub describes it. */
export interface Pull extends PrRef {
  title: string
  state: 'closed' | 'draft' | 'merged' | 'open'
  /** A check of its last commit failed. */
  failing: boolean
  base: string
  /** The branch it merges, when that branch is in the same repository: a fork's `main` is nobody's base. */
  head?: string
  /** Its place in a GitHub stack; position 1 is the bottom layer. */
  stack?: { key: StackKey; position: number }
}

/** Runs `gh` in `cwd` and answers what it printed, whatever its exit code; '' when it could not run. */
export type Gh = (args: readonly string[], cwd?: string) => Promise<string>

export const runGh: Gh = (args, cwd) =>
  new Promise(resolve => {
    const env = { ...process.env, GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' }

    // One missing pull request makes `gh` exit 1 with the others' answers printed.
    execFile('gh', [...args], { ...(cwd ? { cwd } : {}), env, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }, (_error, stdout) => resolve(stdout))
  })

const FIELDS =
  'number title state isDraft isCrossRepository url headRefName baseRefName commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }'

/** Only github.com is known to have stacks; a server without the field would refuse the whole query. */
const STACK = `stack { number entries(first: 100) { nodes { position pullRequest { ${FIELDS} } } } }`

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const nodes = (v: unknown) => {
  const list = record(v)?.['nodes']

  return Array.isArray(list) ? list.map(record) : []
}

function pullOf(v: unknown, stack?: Pull['stack']): Pull[] {
  const p = record(v)
  const ref = prRef(p?.['url'])

  if (!p || !ref) {
    return []
  }

  const state = p['state'] === 'MERGED' ? 'merged' : p['state'] === 'CLOSED' ? 'closed' : p['isDraft'] === true ? 'draft' : 'open'
  const head = p['isCrossRepository'] === false && text(p['headRefName'])
  const checks = record(record(nodes(p['commits'])[0]?.['commit'])?.['statusCheckRollup'])?.['state']

  return [
    {
      ...ref,
      base: text(p['baseRefName']),
      failing: checks === 'FAILURE' || checks === 'ERROR',
      ...(head ? { head } : {}),
      ...(stack ? { stack } : {}),
      state,
      title: text(p['title'])
    }
  ]
}

/** `refs` as GitHub describes them, and every other layer of the stacks they are in; one request per host. */
export async function readPulls(gh: Gh, refs: readonly PrRef[]): Promise<Pull[]> {
  const read = async (host: string) => {
    const parts = refs
      .filter(r => r.host === host)
      .map((r, i) => {
        const [owner, name] = r.repository.split('/')

        return `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${r.number}) { ${FIELDS} ${host === 'github.com' ? STACK : ''} } }`
      })

    const answer = record(parseJson(await gh(['api', 'graphql', '--hostname', host, '-f', `query=query { ${parts.join(' ')} }`])))

    return Object.values(record(answer?.['data']) ?? {}).flatMap(repository => {
      const p = record(repository)?.['pullRequest']
      const stack = record(record(p)?.['stack'])
      const [pull] = pullOf(p)

      if (!pull || !stack) {
        return pull ?? []
      }

      const key = stackKey(host, pull.repository, Number(stack['number']))

      const layers = nodes(stack['entries']).flatMap(e => pullOf(e?.['pullRequest'], { key, position: Number(e?.['position']) }))

      return layers.some(l => l.url === pull.url) ? layers : [pull]
    })
  }

  return (await Promise.all([...new Set(refs.map(r => r.host))].map(read))).flat()
}

/** The pull request of the branch checked out in `cwd`, which `gh` finds as `gh pr view` does. */
export async function branchPull(gh: Gh, cwd: string): Promise<PrRef | undefined> {
  return prRef(record(parseJson(await gh(['pr', 'view', '--json', 'url'], cwd)))?.['url'])
}

/**
 * `refs` (oldest first) as the list shows them: newest first, with the layers of a stack together,
 * bottom first. A stack is GitHub's own, with the layers nobody linked, else the links whose base is
 * another link's branch. A closed link whose branch an open one took over is in no stack.
 */
export function stacked(refs: readonly PrRef[], known: ReadonlyMap<PrKey, Pull>): PrRef[][] {
  const placed = new Set<PrKey>()
  const near = (a: Pull, b: Pull) => a.host === b.host && a.repository === b.repository
  const pulls = refs.flatMap(r => known.get(prKey(r)) ?? [])
  const replaced = (p: Pull) => p.state === 'closed' && p.head && pulls.some(q => near(p, q) && q.head === p.head && (q.state === 'open' || q.state === 'draft'))
  const loose = pulls.filter(p => !p.stack && !replaced(p))
  const on = (upper: Pull, lower: Pull) => near(upper, lower) && upper.base === lower.head

  /** `p`, then the layers above it, each once. */
  const up = (p: Pull): Pull[] => {
    if (placed.has(prKey(p))) {
      return []
    }

    placed.add(prKey(p))

    return [p, ...loose.filter(q => on(q, p)).flatMap(up)]
  }

  const bottom = (p: Pull, seen: readonly Pull[] = []): Pull => {
    const below = loose.findLast(q => on(p, q))

    return below && !seen.includes(below) ? bottom(below, [...seen, p]) : p
  }

  return refs.toReversed().flatMap(ref => {
    const pull = known.get(prKey(ref))

    if (placed.has(prKey(ref))) {
      return []
    }

    if (!pull?.stack) {
      return [pull && loose.includes(pull) ? up(bottom(pull)) : [ref]]
    }

    const { key } = pull.stack
    const layers = [...known.values()].filter(p => p.stack?.key === key).sort((a, b) => (a.stack?.position ?? 0) - (b.stack?.position ?? 0))
    layers.forEach(p => placed.add(prKey(p)))

    return [layers]
  })
}

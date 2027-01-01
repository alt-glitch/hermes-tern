// The PRs the agent linked to this conversation (`link_pull_request`, the plugin's own tool) and the
// review guides it wrote for them (`write_review_guide`). The plugin's Python half keeps both under
// the conversation's root (pull_requests.py) and answers the plugin RPC method below with them. A
// live turn's link calls carry both in their results; a subagent's, which run in a session of their
// own, reach the pane as the session event `LINKS_CHANGED`, after which it reads them again.

import type { ToolCall } from '../model.js'
import { record } from '../wire/json.js'
import type { Requester } from '../wire/rpc.js'

/** A pull request; only prRef makes one, so the same pull request always has the same fields. */
export interface PrRef {
  /** Lower case, with its port when the address has one. */
  host: string
  /** `owner/repo`, lower case. */
  repository: string
  number: number
  url: string
}

/** One stop of a review guide. */
export interface GuideStop {
  title: string
  /** Markdown. */
  notes: string
  /** Repository paths, each optionally `path:line`. */
  files: readonly string[]
  questions: readonly string[]
}

/** The agent's tour of one PR, as pull_requests.py stores it. */
export interface Guide {
  /** The head commit it was written for. */
  headSha?: string
  /** Markdown. */
  summary: string
  stops: readonly GuideStop[]
}

/** The conversation's review guides by `owner/repo#number` (lower case). */
export type Guides = Readonly<Record<string, Guide>>

/** What a link tool's result and the plugin RPC carry: the links, oldest first, and the guides. */
export interface Linked {
  refs: PrRef[]
  guides: Guides
}

export const GUIDE_TOOL = 'write_review_guide'
export const LINK_TOOLS = new Set(['link_pull_request', 'list_pull_requests', 'unlink_pull_request', GUIDE_TOOL])

/** The plugin RPC method that answers a conversation's links, and the session event that says they changed (pull_requests.py). */
export const LINKED_METHOD = 'plugin.hermes-tern.pull_requests.linked'
export const LINKS_CHANGED = 'plugin.hermes-tern.pull_requests.changed'

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
/** An owner or a repository; `.` and `..` would be steps in the path. */
const NAME = '(?!\\.\\.?/)[A-Za-z0-9_.-]+'
/** Nine digits at most: past any real pull request, and still an exact number. */
const PR_URL = new RegExp(`^https://(${LABEL}(?:\\.${LABEL})*(?::[1-9][0-9]{0,4})?)/(${NAME}/${NAME})/pull/([1-9][0-9]{0,8})$`)

/**
 * The pull request at `url`, whoever names it (the gateway, `gh`, a branch): undefined unless `url` is
 * exactly `https://<host>/<owner>/<repo>/pull/<number>`. GitHub ignores capitals in names, so they go.
 */
export function prRef(url: unknown): PrRef | undefined {
  const [, host, repository, number] = (typeof url === 'string' ? PR_URL.exec(url) : undefined) ?? []

  if (!host || !repository || !number) {
    return undefined
  }

  const at = `${host}/${repository}`.toLowerCase()

  return { host: host.toLowerCase(), number: Number(number), repository: repository.toLowerCase(), url: `https://${at}/pull/${number}` }
}

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const lines = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

function guideOf(v: unknown): Guide {
  const g = record(v)
  const sha = text(g?.['head_sha'])
  const stops = Array.isArray(g?.['stops']) ? g['stops'].map(record) : []

  return {
    ...(sha ? { headSha: sha } : {}),
    stops: stops.map(s => ({ files: lines(s?.['files']), notes: text(s?.['notes']), questions: lines(s?.['questions']), title: text(s?.['title']) })),
    summary: text(g?.['summary'])
  }
}

const guidesOf = (v: unknown): Guides => Object.fromEntries(Object.entries(record(v) ?? {}).map(([key, g]) => [key, guideOf(g)]))

function linkedOf(v: unknown): Linked | undefined {
  const r = record(v)
  const linked = r?.['linked']

  if (!Array.isArray(linked)) {
    return undefined
  }

  const refs = linked.flatMap(l => prRef(record(l)?.['url']) ?? [])

  // Two records can name one pull request in different capitals.
  return { guides: guidesOf(r?.['guides']), refs: [...new Map(refs.map(ref => [ref.url, ref])).values()] }
}

/** The links and guides a link tool's result carries, when the call succeeded. */
export function linkedFromResult(call: Pick<ToolCall, 'name' | 'outcome' | 'result'>): Linked | undefined {
  return LINK_TOOLS.has(call.name) && call.outcome.kind === 'done' ? linkedOf(call.result) : undefined
}

/** The `owner/repo#number` a finished `write_review_guide` wrote. */
export function guideWritten(call: Pick<ToolCall, 'name' | 'outcome' | 'result'>): string | undefined {
  const written = call.name === GUIDE_TOOL && call.outcome.kind === 'done' ? record(call.result)?.['written'] : undefined

  return typeof written === 'string' ? written : undefined
}

/** `ref` as the guides are keyed: `owner/repo#number`, lower case. */
export const guideKey = (ref: PrRef) => `${ref.repository}#${ref.number}`

/** The links and guides of session `sid`'s conversation, as the plugin answers them. */
export async function linkedPullRequests(gw: Requester, sid: string): Promise<Linked> {
  return linkedOf(await gw.request<unknown>(LINKED_METHOD, { session_id: sid })) ?? { guides: {}, refs: [] }
}

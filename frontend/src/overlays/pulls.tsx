// The conversation's pull requests as links (the sidebar's section and the Pull requests sheet), and
// a PR's review guide. A click on a PR or on a guide's file is the Tern window's to open
// (prs/open.ts), so the pane hears nothing of it and the sheet stays; Enter asks for the same click.

import { hostname } from 'node:os'

import type { JSX, Key } from '@stencil-hq/tern'

import type { ChatPorts } from '../app/ports.js'
import { optional } from '../core/assert.js'
import { prKey } from '../core/ids.js'
import { plural } from '../core/text.js'
import type { Pull } from '../prs/github.js'
import type { LinkedPrs } from '../prs/linked.js'
import type { Guide, PrRef } from '../prs/links.js'
import { clickLink, fileUrl, linkProps, openUrl } from '../prs/open.js'
import { actionsRow } from '../view/ui/button.js'

import type { Overlay } from './overlay.js'
import { moveSelection } from './search.js'

/** What the pull requests' rows and sheets reach of the app. */
export type PullsHost = Pick<ChatPorts, 'changed' | 'close' | 'notice' | 'open' | 'prs' | 'reveal' | 'scroll'>

/** A row of the list: a PR, or the guide the agent wrote for the PR above it. */
interface PullRow {
  kind: 'guide' | 'pr'
  /** The node's key among the rows. */
  key: string
  ref: PrRef
  node: JSX.Element
}

/** Opens `url` in the browser of this computer, where no window took the click, and says so. */
async function browse(host: Pick<PullsHost, 'notice'>, url: string, name: string) {
  if (await openUrl(url)) {
    host.notice(`Opened ${name} in the browser on ${hostname()}. A click opens it from the Tern window you are using.`)
  } else {
    host.notice(`A key can open ${name} only in a Tern window on ${hostname()}. Click it instead: ${url}`, 'warning')
  }
}

/** Opens `url` for a key: in Tern, else in the browser. */
async function follow(host: Pick<PullsHost, 'notice'>, url: string, name: string) {
  if (!(await clickLink(url))) {
    await browse(host, url, name)
  }
}

const STATES: Record<Pull['state'], { label: string; tone: 'accent' | 'muted' | 'success' }> = {
  closed: { label: 'Closed', tone: 'muted' },
  draft: { label: 'Draft', tone: 'muted' },
  merged: { label: 'Merged', tone: 'accent' },
  open: { label: 'Open', tone: 'success' }
}

/** The state of `pull` in words; failed checks matter only while it can still merge. */
function stateOf(pull: Pull): { label: string; tone: 'accent' | 'error' | 'muted' | 'success' } {
  const failing = pull.failing && (pull.state === 'open' || pull.state === 'draft')

  return failing ? { label: pull.state === 'draft' ? 'Draft, checks failing' : 'Checks failing', tone: 'error' } : STATES[pull.state]
}

/** The row of `ref`: its number and repository, under its title and beside its state when `pull` has them. */
function pullRow(ref: PrRef, pull?: Pull, notes: readonly string[] = []): PullRow {
  const { key, ...link } = linkProps('pr', ref.url)
  const state = pull && stateOf(pull)

  return {
    key,
    kind: 'pr',
    node: state ? (
      <item
        detail={[{ s: state.tone, t: state.label }, { t: ['', `#${ref.number} ${ref.repository}`, ...notes].join(' · ') }]}
        icon="merge"
        key={key}
        label={pull.title}
        role="hermes.pulls.pr"
        tone={state.tone}
        {...link}
      />
    ) : (
      <item detail={[ref.repository, ...notes].join(' · ')} icon="merge" key={key} label={`#${ref.number}`} {...link} />
    ),
    ref
  }
}

/** The row of the guide written for `ref`, when there is one. */
function guideRow(prs: Pick<LinkedPrs, 'guide'>, ref: PrRef, onGuide: (ref: PrRef) => void): PullRow[] {
  const guide = prs.guide(ref)
  const key = `guide:${prKey(ref)}`

  return guide
    ? [
        {
          key,
          kind: 'guide',
          node: (
            <item
              detail={plural(guide.stops.length, 'stop')}
              icon="compass"
              key={key}
              label="Review guide"
              onClick={() => onGuide(ref)}
              role="hermes.pulls.guide"
            />
          ),
          ref
        }
      ]
    : []
}

/** The links alone, newest first, each over its guide's row: the sidebar stays open, so it shows nothing that goes stale. */
export function linkRows(prs: Pick<LinkedPrs, 'entries' | 'guide'>, onGuide: (ref: PrRef) => void): PullRow[] {
  return prs.entries().toReversed().flatMap(ref => [pullRow(ref), ...guideRow(prs, ref, onGuide)])
}

/** The sheet's rows: what GitHub said of each PR, a stack's layers counted from its bottom, and the guides. */
function sheetRows(prs: LinkedPrs, onGuide: (ref: PrRef) => void): PullRow[] {
  return prs.groups().flatMap(group =>
    group.flatMap((ref, i) => {
      const notes = [...(group.length > 1 ? [`stack ${i + 1} of ${group.length}`] : []), ...(prs.onBranch(ref) ? ['current branch'] : [])]

      return [pullRow(ref, prs.pull(ref), notes), ...guideRow(prs, ref, onGuide)]
    })
  )
}

/** Opens `pick`, or the only linked PR; without a pick and an only one, the list. */
export async function openPrs(host: PullsHost, pick?: PrRef): Promise<void> {
  const refs = host.prs.entries()
  const ref = pick ?? (refs.length === 1 ? refs[0] : undefined)

  if (!ref) {
    openPullList(host)

    return
  }

  // The pill links to an only PR; one of several is linked from the sheet.
  const sheet = refs.length > 1 ? showPullList(host, ref) : undefined
  const clicked = await clickLink(ref.url)

  if (sheet) {
    host.close(sheet)
  }

  if (!clicked) {
    await browse(host, ref.url, `#${ref.number}`)
  }
}

/** Opens the list with what is known and asks GitHub for the rest. */
export function openPullList(host: PullsHost) {
  showPullList(host)
  void host.prs.look()
}

/** Shows the list, on `focus` when given. */
function showPullList(host: PullsHost, focus?: PrRef): Overlay {
  const guide = (ref: PrRef) => openGuide(host, ref)
  const rows = () => sheetRows(host.prs, guide)
  let selected = focus && linkProps('pr', focus.url).key

  /** The selected row, held by its key from the first one drawn: the answers reorder the rows, and Enter must open the one that was picked. */
  const current = (list: readonly PullRow[]) => {
    const at = list.find(r => r.key === selected) ?? list[0]
    selected = at?.key

    return at
  }

  const overlay: Overlay = {
    key: 'pulls',
    modal: true,
    node: id => {
      const list = rows()
      const at = current(list)

      return (
        <overlay anchor="bottom" head="Pull requests" key="pulls" modal role="hermes.pulls" size="lg">
          <col gap="md" key="body">
            <list
              empty={host.prs.looking ? "Looking for this branch's pull request…" : 'No pull requests yet. Hermes links each one it opens or works on.'}
              key="list"
              max={{ lines: 17 }}
              role="hermes.pulls.list"
              {...optional('selected', at ? `${id}.body.list.${at.key}` : undefined)}
            >
              {list.map(r => r.node)}
            </list>
            {actionsRow([{ hint: 'escape', key: 'close', keys: ['escape'], label: 'Close', onClick: () => host.close(overlay) }])}
          </col>
        </overlay>
      )
    },
    onKey: (k: Key) => {
      const list = rows()
      const at = current(list)

      if (k.name === 'escape') {
        host.close(overlay)
      } else if (k.name === 'enter' && at) {
        if (at.kind === 'guide') {
          guide(at.ref)
        } else {
          void follow(host, at.ref.url, `#${at.ref.number}`)
        }
      } else {
        selected = moveSelection(k, list.map(r => r.key), at?.key) ?? at?.key
      }

      return true
    }
  }

  host.open(overlay)

  return overlay
}

/** A link of the guide sheet: the PR, or a file of stop `stop`. */
interface GuideLink {
  key: string
  label: string
  url: string
  stop?: number
}

const guideLinks = (ref: PrRef, guide: Guide): GuideLink[] => [
  { key: 'pr', label: `#${ref.number} ${ref.repository}`, url: ref.url },
  ...guide.stops.flatMap((s, stop) => s.files.map((file, i) => ({ key: `f${i}`, label: file, stop, url: fileUrl(ref, file) })))
]

/** Opens the review guide of `ref`: its summary, then each stop with its notes, files and questions. */
export function openGuide(host: PullsHost, ref: PrRef) {
  let picked = 0
  let nodeId = ''

  /** The node id of link `l`, for the reveal that follows the keys. */
  const idOf = (l: GuideLink) => `${nodeId}.body.${l.stop === undefined ? 'top' : `s${l.stop}.files`}.${linkProps(l.key, l.url).key}`

  const linkNode = (l: GuideLink, on: boolean) => {
    const { key, ...link } = linkProps(l.key, l.url)

    return (
      <row key={key} role="hermes.guide.link" title={l.stop === undefined ? 'Open the pull request' : `Open the Files tab of #${ref.number}`} {...link} {...(on ? { mark: 'pick' } : {})}>
        <text key="t" spans={[{ s: 'link', t: l.label }]} />
      </row>
    )
  }

  const overlay: Overlay = {
    key: 'guide',
    modal: true,
    node: id => {
      nodeId = id
      const guide = host.prs.guide(ref)
      const links = guide ? guideLinks(ref, guide) : []
      const drawn = links.map((l, i) => ({ node: linkNode(l, i === picked), stop: l.stop }))
      const of = (stop?: number) => drawn.filter(d => d.stop === stop).map(d => d.node)

      return (
        <overlay anchor="bottom" head="Review guide" key="guide" modal role="hermes.guide" size="lg">
          <col gap="md" key="body">
            <row align="center" gap="sm" key="top">
              {of()}
              {guide?.headSha ? <text key="sha" spans={[{ s: 'muted', t: `written for ${guide.headSha.slice(0, 7)}` }]} /> : null}
            </row>
            <md key="summary" text={guide?.summary || 'This guide was removed.'} />
            {(guide?.stops ?? []).map((s, i) => (
              <col gap="xs" key={`s${i}`} role="hermes.guide.stop">
                <text key="title" spans={[{ s: 'muted', t: `${i + 1}  ` }, { s: 'strong', t: s.title }]} wrap="word" />
                <md key="notes" text={s.notes} />
                {s.files.length ? (
                  <row gap="sm" key="files" wrap>
                    {of(i)}
                  </row>
                ) : null}
                {s.questions.length ? <md key="questions" text={s.questions.map(q => `- ${q}`).join('\n')} /> : null}
              </col>
            ))}
            {actionsRow([{ hint: 'escape', key: 'close', keys: ['escape'], label: 'Close', onClick: () => host.close(overlay) }])}
          </col>
        </overlay>
      )
    },
    onKey: (k: Key) => {
      const guide = host.prs.guide(ref)
      const links = guide ? guideLinks(ref, guide) : []
      const step = k.name === 'down' || k.name === 'right' || (k.name === 'tab' && !k.shift) ? 1 : k.name === 'up' || k.name === 'left' || k.name === 'tab' ? -1 : 0
      const at = links[picked]

      if (k.name === 'escape') {
        host.close(overlay)
      } else if (k.name === 'enter' && at) {
        void follow(host, at.url, at.stop === undefined ? `#${ref.number}` : at.label)
      } else if (k.name === 'page_down' || k.name === 'space') {
        host.scroll(`${nodeId}.body`, 'page-down')
      } else if (k.name === 'page_up') {
        host.scroll(`${nodeId}.body`, 'page-up')
      } else if (step && links.length) {
        picked = Math.max(0, Math.min(links.length - 1, picked + step))
        const next = links[picked]

        if (next) {
          host.reveal(idOf(next))
        }
      }

      return true
    }
  }

  host.open(overlay)
}

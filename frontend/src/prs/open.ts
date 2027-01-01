// Opening a pull request in Tern's own viewer. A node with an `href` and the built-in `open` action
// is opened by the Tern window that shows the pane: its GitHub block when it can draw the page, else
// the browser (an older Tern, "Open GitHub pages in Tern" turned off, a phone). The protocol has no
// message by which a program opens a link, so a key asks the window to click the same node through
// `tern ctl`, which reaches only a window on this computer.

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { launchEnv } from '../config/env.js'
import { parseJson, record } from '../wire/json.js'

import type { PrRef } from './links.js'

/** How long an opener has to fail. `xdg-open` may be the browser itself, and then runs until that closes. */
const OPENER_MS = 1500

/** Opens `url` in this computer's default browser; false when the opener failed or there is none. */
export function openUrl(url: string): Promise<boolean> {
  const opened = new Promise<boolean>(resolve => {
    // Its own session and no streams: it can neither draw in the pane nor end with it.
    const opener = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' })
    const wait = setTimeout(() => resolve(true), OPENER_MS)

    const settle = (ok: boolean) => {
      clearTimeout(wait)
      resolve(ok)
    }

    opener.once('error', () => settle(false))
    opener.once('exit', code => settle(code === 0))
    opener.unref()
  })

  return opened.catch(() => false)
}

/**
 * How the id of every node that opens `url` ends: a hash of the address, then the pane, as a window can
 * show several. No character of the address is in it, so none reaches the selector clickLink sends.
 */
const linkEnd = (url: string) => `:${createHash('sha256').update(url).digest('hex').slice(0, 32)}~${paneNumber()}`

/** The Tern pane this runs in; '' outside Tern, and for a value that is no number, as it goes in the selector. */
const paneNumber = () => /^\d+$/.exec(launchEnv().pane)?.[0] ?? ''

/** The props of a node that opens `url` on a click; `name` tells it from a sibling with the same `url`. */
export function linkProps(name: string, url: string) {
  return { actions: { click: 'open' }, href: url, key: `${name}${linkEnd(url)}` }
}

/** The page of `file` (a repository path, optionally `path:line`) in the PR's Files tab. GitHub scrolls to it; Tern opens the tab. */
export function fileUrl(ref: PrRef, file: string): string {
  const [, path = file, line] = /^(.+?):(\d+)(?:-\d+)?$/.exec(file) ?? []
  const anchor = createHash('sha256').update(path).digest('hex')

  return `${ref.url}/files#diff-${anchor}${line ? `R${line}` : ''}`
}

/** What the window said to a click: `absent` when it draws no such node. */
type Click = 'absent' | 'done' | 'unreachable'

function click(end: string): Promise<Click> {
  return new Promise(resolve => {
    // `tern ctl` exits 1 on a refusal, with the reason on stdout.
    execFile('tern', ['ctl', `a11y click "[data-id$='${end}']"`], { timeout: 10_000 }, (_error, stdout) => {
      const reply = record(parseJson(stdout))
      // The refusal is in the user's language; only one about the node quotes the selector.
      resolve(reply?.['ok'] === true ? 'done' : String(reply?.['error']).includes(end) ? 'absent' : 'unreachable')
    })
  })
}

/** A sheet opened by the same key may not be drawn yet: the click is tried this often, this far apart. */
const TRIES = 5
const TRY_MS = 120

/** Clicks this pane's node that links to `url` (linkProps), for a key; false when no window here can. */
export async function clickLink(url: string): Promise<boolean> {
  // Without a daemon's pane around it, `tern ctl` would reach whatever `tern serve` runs.
  if (!process.env['TERN_PANE_SOCKET'] || !paneNumber()) {
    return false
  }

  for (let i = 0; i < TRIES; i++) {
    const answer = await click(linkEnd(url))

    if (answer !== 'absent') {
      return answer === 'done'
    }

    await sleep(TRY_MS)
  }

  return false
}

/** The PR pill: a link to the only linked PR, or how many there are. */
export function prsPill(refs: readonly PrRef[]): { text: string; tone: 'muted'; url?: string } | undefined {
  const [only] = refs

  if (!only) {
    return undefined
  }

  return refs.length === 1 ? { text: `#${only.number}`, tone: 'muted', url: only.url } : { text: `${refs.length} PRs`, tone: 'muted' }
}

// One frame of the pane, its steps in a fixed order: a pill that left hands the keys back
// (Hud.prune), the completion list follows the composer, the surface gets the whole view (the
// dock from dockModel(), the layers, the transcript), and then the caret moves where it belongs,
// sent only when that changed. Every step but those three only reads.

import type { JSX } from '@stencil-hq/tern'

import type { Hud } from '../chrome/hud.js'
import type { Sidebar } from '../chrome/sidebar.js'
import type { Entry } from '../model.js'
import type { HomeCx } from '../home/cx.js'
import { isFresh } from '../home/model.js'
import type { Completion } from '../overlays/completion.js'
import type { Overlay } from '../overlays/overlay.js'
import { COMPOSER_ID, INPUT_ID, type SurfaceHost } from '../surface/host.js'
import type { Transcript } from '../transcript/store.js'
import { type DockActions, dockNodes } from '../view/dock.js'
import { type DockSources, dockModel, isModal, shownPills } from '../view/dockModel.js'
import { entryNode, type TranscriptContext } from '../view/transcript.js'
import type { WelcomeContext } from '../view/welcome.js'

/** What a frame reads and the three things it changes: the pills' focus, the completion and the surface. */
export interface FrameCx extends DockSources {
  readonly surface: Pick<SurfaceHost, 'closed' | 'follow' | 'render'> & { readonly settle?: SurfaceHost['settle'] }
  readonly hud: Pick<Hud, 'focused' | 'prune' | 'queueStart' | 'todosOpen'>
  readonly completion: Pick<Completion, 'ghost' | 'nodes' | 'update'>
  readonly overlays: readonly Pick<Overlay, 'focus' | 'key' | 'modal' | 'node'>[]
  readonly transcript: Pick<Transcript, 'currentTodos' | 'entries'>
  readonly sidebar: Pick<Sidebar, 'node'>
  /** Tern has the aside feature: the session sidebar docks at the right edge. */
  aside(): boolean
  /** The dock's buttons, bound once. */
  readonly actions: DockActions
  /** The welcome card's logo, version and tip; the backend's version stands in for a missing one. */
  readonly welcome: WelcomeContext
  /** The home briefing at `now`, drawn in the welcome card while the session has no prompt yet. */
  homeAt?(now: number): HomeCx | undefined
  /** What is turned on in /experiments. */
  readonly experiments?: { readonly home: boolean }
  /** The Copy buttons: the entry whose button reads Copied, and what a click does. */
  readonly copies: Pick<TranscriptContext, 'copied' | 'copy'>
  /** A message's right-click Save as note. */
  readonly note: (text: string) => void
}

interface MainCache {
  entries: readonly Entry[]
  len: number
  last: Entry | undefined
  lastRev: number
  copied: string | undefined
  welcomeLogo: string | undefined
  welcomeVersion: string
  welcomeHome: HomeCx | undefined
  revs: number[]
  children: readonly JSX.Element[]
}

const mainMemo = new WeakMap<FrameCx, MainCache>()
const settledEntries = new WeakMap<FrameCx, WeakSet<Entry>>()

function entryRev(e: Entry | undefined): number {
  return e && (e.kind === 'turn' || e.kind === 'compaction') ? e.rev : 0
}

/** Whether `e` is finished and unlikely to change again (eligible for Tern's `settle` hint). */
function isSettledEntry(e: Entry, copied: string | undefined): boolean {
  if (e.id === copied) {
    return false
  }

  return e.kind === 'user' || (e.kind === 'turn' && e.end !== undefined)
}

/** Whether two frames' homes draw the same: both absent, or the same revision in the same minute. */
function sameHome(a: HomeCx | undefined, b: HomeCx | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.rev === b.rev && Math.floor(a.now / 60_000) === Math.floor(b.now / 60_000))
}

/** Builds (or reuses) the `main` region children array so unchanged transcripts skip reconciliation in O(1). */
function mainRegion(cx: FrameCx, entries: readonly Entry[], ctx: TranscriptContext): readonly JSX.Element[] {
  const prev = mainMemo.get(cx)
  const last = entries.at(-1)
  const lastRev = entryRev(last)

  if (
    prev &&
    prev.entries === entries &&
    prev.len === entries.length &&
    prev.last === last &&
    prev.lastRev === lastRev &&
    prev.copied === ctx.copied &&
    prev.welcomeLogo === ctx.welcome.logo &&
    prev.welcomeVersion === ctx.welcome.version &&
    sameHome(prev.welcomeHome, ctx.welcome.home)
  ) {
    // Check in-place mutations on earlier turns/compactions with a pure integer compare (zero allocations).
    let unchanged = true

    for (let i = 0; i < entries.length; i++) {
      if (entryRev(entries[i]) !== prev.revs[i]) {
        unchanged = false
        break
      }
    }

    if (unchanged) {
      return prev.children
    }
  }

  const children = new Array<JSX.Element>(entries.length)
  const revs = new Array<number>(entries.length)

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]

    if (e) {
      children[i] = entryNode(e, `main.${e.id}`, ctx)
      revs[i] = entryRev(e)
    }
  }

  mainMemo.set(cx, {
    children,
    copied: ctx.copied,
    entries,
    last,
    lastRev,
    len: entries.length,
    revs,
    welcomeHome: ctx.welcome.home,
    welcomeLogo: ctx.welcome.logo,
    welcomeVersion: ctx.welcome.version
  })

  return children
}

/** Draws one frame at `now`; nothing once the surface closed. */
export function drawFrame(cx: FrameCx, now = Date.now()) {
  if (cx.surface.closed) {
    return
  }

  const modal = isModal(cx.overlays)
  const entries = transcriptContext(cx, now)
  const runningAgents = cx.agents.running()
  const currentTodos = cx.transcript.currentTodos()
  const cached = { currentTodos, runningAgents }

  // A pill that left (its last process aged out) hands the keys back.
  cx.hud.prune(shownPills(cx, now, cached))

  // Every composer change (keys, native edits and undo, submits, queue edits) ends in a render: refresh here.
  if (!modal) {
    cx.completion.update(cx.composer)
  }

  const list = cx.transcript.entries
  const main = mainRegion(cx, list, entries)

  const dock = dockModel(cx, now, cached)

  if (dock.queue.rows.length <= 2 || cx.hud.queueStart >= dock.queue.rows.length) {
    cx.hud.queueStart = 0
  }

  cx.surface.render({
    dock: dockNodes(dock, cx.actions),
    layer: [
      ...(cx.aside() ? [cx.sidebar.node('layer.sidebar')].filter(n => n !== null) : []),
      ...cx.overlays.map(o => o.node(`layer.${o.key}`)),
      ...(modal ? [] : cx.completion.nodes(COMPOSER_ID))
    ],
    main
  })

  if (cx.surface.settle) {
    let seen = settledEntries.get(cx)

    if (!seen) {
      seen = new WeakSet()
      settledEntries.set(cx, seen)
    }

    for (const e of list) {
      if (!seen.has(e) && isSettledEntry(e, entries.copied)) {
        seen.add(e)
        cx.surface.settle(`main.${e.id}`)
      }
    }
  }

  cx.surface.follow(focusOf(cx))
}

/** What the transcript's entries draw with this frame. */
function transcriptContext(cx: FrameCx, now: number): TranscriptContext {
  const info = cx.session.info
  const backend = info?.version && info.version !== 'unknown' ? `v${info.version}` : ''

  return {
    copied: cx.copies.copied,
    copy: cx.copies.copy,
    // Notes live on the home: no Save as note while its experiment is off.
    ...(cx.experiments?.home ? { note: cx.note } : {}),
    now,
    welcome: {
      ...cx.welcome,
      home: cx.homeAt && isFresh(cx.transcript.entries) ? cx.homeAt(now) : undefined,
      version: cx.welcome.version || backend
    }
  }
}

/** Where the caret goes: the top overlay's field; none under a modal sheet without one or while a pill holds the keys; else the composer. */
function focusOf(cx: Pick<FrameCx, 'hud' | 'overlays'>): string | null {
  const top = cx.overlays.at(-1)

  return top?.focus ? top.focus(`layer.${top.key}`) : top?.modal || cx.hud.focused ? null : INPUT_ID
}

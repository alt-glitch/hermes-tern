// The dock's view model: what dockNodes() draws, read from the stores once per frame. dockModel()
// only reads (a frame runs its side effects before it, in app/frame.ts), and none of what it
// returns is a handler: the dock's actions are bound once, beside the stores (app/actions.ts).

import type { Usage } from '@hermes/shared/gateway-events'
import type { SessionInfo } from '@hermes/shared/gateway-types'

import type { Agents } from '../agents/store.js'
import { type Hud, type Pill, pills, todos } from '../chrome/hud.js'
import type { NoticeStrip } from '../chrome/notices.js'
import type { Reconnect } from '../chrome/reconnect.js'
import type { TrayState } from '../chrome/tray.js'
import type { SessionIds } from '../core/ids.js'
import type { Attachments } from '../draft/attachments.js'
import type { Composer } from '../draft/composer.js'
import type { LinkedPrs } from '../prs/linked.js'
import type { Todo } from '../model.js'
import { capsOf } from '../modelCaps.js'
import type { Completion } from '../overlays/completion.js'
import type { Overlay } from '../overlays/overlay.js'
import { prsPill } from '../prs/open.js'
import { isRunning, type Processes, processTone } from '../processes/store.js'
import type { Automation } from '../session/automation.js'
import type { PendingModel } from '../session/state.js'
import { fastTier } from '../session/fast.js'
import type { SessionTitle } from '../session/title.js'
import type { Transcript } from '../transcript/store.js'
import type { Activity } from '../turn/activity.js'
import type { PromptQueue } from '../turn/queue.js'

import type { DockActivity, DockContext, ShellsPill } from './dock.js'

/** The composer's placeholder. */
export const PLACEHOLDER = 'Ask Hermes — / commands · @ files'

/** What the dock reads, each part a narrow view of the store that owns it. */
export interface DockSources {
  readonly session: { readonly pendingModel?: Pick<PendingModel, 'target'>; readonly ref: Pick<SessionIds, 'live'>; readonly info: SessionInfo | null; readonly usage: Usage | null }
  readonly activity: Pick<Activity, 'busy' | 'compacting'>
  readonly composer: Composer
  readonly completion: Pick<Completion, 'ghost'>
  /** The open overlays, bottom first: a modal one on top takes the keys and the completion. */
  readonly overlays: readonly Pick<Overlay, 'modal'>[]
  readonly attachments: Pick<Attachments, 'chips'>
  readonly automation: Pick<Automation, 'goal' | 'loop' | 'loopSnapshot'>
  readonly reconnect: Pick<Reconnect, 'redial'>
  readonly hud: Pick<Hud, 'focused' | 'queueStart' | 'todosOpen'>
  readonly transcript: Pick<Transcript, 'currentTodos'>
  readonly agents: Pick<Agents, 'all' | 'running'> | Pick<Agents, 'running'>
  readonly processes: Pick<Processes, 'recent'>
  readonly prs: Pick<LinkedPrs, 'entries'>
  readonly notices: Pick<NoticeStrip, 'current'>
  readonly title: Pick<SessionTitle, 'text'>
  readonly queue: Pick<PromptQueue, 'rows'>
  /** Native Tern `omp.tray` state and feature check, when the terminal supports `tray`. */
  readonly tray?: Pick<TrayState, 'isDismissed' | 'peek'> | undefined
  readonly trayEnabled?: (() => boolean) | undefined
}

/** What the pills are counted from. */
export type PillReads = Pick<DockSources, 'activity' | 'agents' | 'automation' | 'processes' | 'prs' | 'transcript'>

const IDLE: DockActivity = { kind: 'idle' }

/** A modal sheet is on top: it holds the keys, so the composer shows no completion and no pill focus. */
export function isModal(overlays: readonly Pick<Overlay, 'modal'>[]): boolean {
  return overlays.at(-1)?.modal === true
}

/** Per-frame values shared between `shownPills` and `dockModel` so a frame scans the transcript once. */
export interface FrameReads {
  readonly runningAgents?: ReturnType<DockSources['agents']['running']>
  readonly currentTodos?: ReturnType<DockSources['transcript']['currentTodos']>
}

/** The agent's todo list while it matters: a turn runs, or something on it is still open. */
export function shownTodos(src: Pick<DockSources, 'activity' | 'transcript'>, cached?: FrameReads): Todo[] | undefined {
  return todos(cached && 'currentTodos' in cached ? cached.currentTodos : src.transcript.currentTodos(), Boolean(src.activity.busy))
}

/** The pills above the composer at `now`, left to right: what the pill keys move over. */
export function shownPills(src: PillReads & Pick<DockSources, 'trayEnabled'>, now: number, cached?: FrameReads): Pill[] {
  const agents = cached?.runningAgents ?? src.agents.running()
  const useTray = src.trayEnabled?.() === true

  return pills({
    agents: useTray ? 0 : agents.length,
    busy: Boolean(src.activity.busy),
    goal: Boolean(src.automation.goal),
    loop: Boolean(src.automation.loop(now)),
    prs: src.prs.entries().length,
    shells: useTray ? 0 : src.processes.recent(now).length,
    todos: shownTodos(src, cached)
  })
}

/**
 * What holds the session: the turn first; a compaction shows only with no turn; with neither, the
 * background agents still running (Hermes goes on by itself once they end), timed from the oldest.
 */
export function dockActivity(a: DockSources['activity'], agents: readonly { readonly startedAt: number }[] = []): DockActivity {
  const { busy, compacting } = a

  if (busy) {
    const step = busy.step && { since: busy.step.since, startedAt: busy.step.at }

    return { kind: 'turn', label: busy.label, since: busy.since, startedAt: busy.startedAt, ...(step ? { step } : {}) }
  }

  if (compacting) {
    return { kind: 'compacting', since: compacting.since, startedAt: compacting.startedAt }
  }

  const oldest = agents.reduce<{ readonly startedAt: number } | undefined>((o, x) => (o && o.startedAt <= x.startedAt ? o : x), undefined)

  return oldest ? { count: agents.length, kind: 'agents', since: oldest, startedAt: oldest.startedAt } : IDLE
}

/** The dock at `now`, from what the stores hold. */
export function dockModel(src: DockSources, now: number, cached?: FrameReads): DockContext {
  const { info, pendingModel, usage } = src.session
  const modal = isModal(src.overlays)
  const used = usage?.context_used ?? 0
  const max = usage?.context_max ?? 0
  const list = shownTodos(src, cached)
  const running = cached?.runningAgents ?? src.agents.running()
  const recentProcesses = src.processes.recent(now)
  const tray = trayOf(src, running, recentProcesses, now)

  return {
    activity: dockActivity(src.activity, running.filter(a => !a.depth)),
    composer: {
      attachments: src.attachments.chips(),
      draft: src.composer,
      ghost: modal ? '' : src.completion.ghost,
      placeholder: PLACEHOLDER,
      ready: src.session.ref.live !== null
    },
    now,
    pills: {
      agents: running.length,
      automation: { goal: src.automation.goal, loop: src.automation.loop(now), loopOwner: src.automation.loopSnapshot },
      focused: modal ? undefined : src.hud.focused,
      prs: prsPill(src.prs.entries()),
      reconnecting: src.reconnect.redial,
      shells: shellsOf(recentProcesses),
      todos: list ? { list, open: src.hud.todosOpen } : undefined
    },
    queue: { canSteer: src.activity.busy !== null, rows: src.queue.rows(), start: src.hud.queueStart },
    route: {
      effort: info?.reasoning_effort ?? '',
      effortWire: info?.reasoning_effort_wire || undefined,
      fast: fastTier(info),
      model: pendingModel ? `${pendingModel.target.payload.model} · pending` : info?.model ?? '',
      reasons: capsOf(info)?.reasoning
    },
    status: {
      branch: info?.branch ?? '',
      compressions: typeof usage?.compressions === 'number' ? usage.compressions : undefined,
      context: max > 0 ? { max, used } : undefined,
      cost: usage?.cost_usd ?? undefined,
      notice: src.notices.current(now),
      rates: {
        cache: typeof usage?.cache_hit_pct === 'number' ? usage.cache_hit_pct : undefined,
        tps: typeof usage?.avg_tps === 'number' && usage.avg_tps > 0 ? usage.avg_tps : undefined
      },
      title: src.title.text || undefined,
      tokens: typeof usage?.total === 'number' ? usage.total : undefined
    },
    ...(tray ? { tray } : {})
  }
}

const AGENT_RETAIN_MS = 60_000

/** Builds the native `omp.tray` model when Tern advertises `tray` and there are live/recent items. */
function trayOf(
  src: DockSources,
  runningAgents: ReturnType<DockSources['agents']['running']>,
  recentProcesses: ReturnType<DockSources['processes']['recent']>,
  now: number
): DockContext['tray'] {
  if (!src.trayEnabled?.()) {
    return undefined
  }

  const allAgents = 'all' in src.agents ? src.agents.all() : runningAgents
  const agents = allAgents.filter(a => {
    if (src.tray?.isDismissed(`agent:${a.id}`)) {
      return false
    }

    if (a.status === 'running' || a.status === 'queued') {
      return true
    }

    const endedAt = a.startedAt + (a.duration ?? 0)

    return now - endedAt <= AGENT_RETAIN_MS
  })

  const processes = recentProcesses.filter(p => !src.tray?.isDismissed(`job:${p.id}`))

  if (!agents.length && !processes.length) {
    return undefined
  }

  return { agents, now, peek: src.tray?.peek, processes }
}

/** The shells pill: the running processes (with their charts) and those that exited lately. */
function shellsOf(recent: ReturnType<DockSources['processes']['recent']>): ShellsPill {
  const exited = recent.filter(p => !isRunning(p))

  return {
    charts: recent.flatMap(p => (p.chart && isRunning(p) ? [{ process: p, view: p.chart }] : [])),
    exited: exited.length,
    running: recent.length - exited.length,
    // The roster puts the newest exit first.
    tone: exited[0] ? processTone(exited[0].state.status) : 'muted'
  }
}

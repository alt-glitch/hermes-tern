// Adopting a session: what the pane takes on when a new, resumed or reattached session becomes the
// shown one. One ordered list of steps, run in this order on every adopt, so the order lives in one
// place: the ids first (everything after reads the adopted session), the transcript's reset (the
// only one), the per-session state, the history, then the stores that follow the session.

import type { SessionResumeResult } from '@hermes/shared/gateway-events'
import type { SessionInfo } from '@hermes/shared/gateway-types'

import type { Agents } from '../agents/store.js'
import type { NoticeStrip } from '../chrome/notices.js'
import type { Sidebar } from '../chrome/sidebar.js'
import type { ConnectWatcher } from '../connections/watcher.js'
import { durable, type DurableSessionId, type LiveSessionId, type SessionIds, type SessionRef } from '../core/ids.js'
import { isFresh } from '../home/model.js'
import type { HomeStore } from '../home/store.js'
import type { LinkedPrs } from '../prs/linked.js'
import type { Media } from '../media.js'
import type { ToolCall } from '../model.js'
import type { Processes } from '../processes/store.js'
import type { PromptSheets } from '../prompts/sheets.js'
import type { Transcript } from '../transcript/store.js'
import type { Activity } from '../turn/activity.js'
import type { PromptQueue } from '../turn/queue.js'
import type { AdaptedSnapshot } from '../wire/rpc.js'
import { pendingRows } from '../wire/schemas.js'

import type { Automation } from './automation.js'
import { busyFrom } from './flow.js'
import type { SessionState } from './state.js'
import type { SessionTitle } from './title.js'

/**
 * What the pane reads of session.create's or session.resume's result, from either gateway: the
 * shared gateway's subscription, and the state of a turn a resumed session may be in.
 */
export type Snapshot = Pick<AdaptedSnapshot, 'session_id'> &
  Partial<Pick<AdaptedSnapshot, 'messages' | 'open_requests' | 'prompts' | 'subscription_id'>> &
  Partial<Pick<SessionResumeResult, 'inflight' | 'pending_connection' | 'running' | 'status' | 'stored_session_id' | 'turn_started_at'>> & {
    info?: SessionInfo
  }

/** One adopt: the snapshot, the ids it names, and the ids shown before it. */
export interface Adoption {
  readonly r: Snapshot
  readonly ref: SessionRef
  readonly previous: SessionIds
}

/** One part of the pane that takes on an adopted session. */
export interface Adoptable {
  adopt(a: Adoption): void
}

/** What adopting reaches of the app. */
export interface AdoptHost {
  readonly state: SessionState
  readonly activity: Pick<Activity, 'busy' | 'endCompaction' | 'set'>
  readonly agents: Pick<Agents, 'adopt' | 'scan'>
  readonly automation: Pick<Automation, 'adopt'>
  readonly connect: Pick<ConnectWatcher, 'restore' | 'watch'>
  readonly home: Pick<HomeStore, 'refresh' | 'touch'>
  readonly media: Pick<Media, 'showAll'>
  readonly notices: Pick<NoticeStrip, 'reset'>
  readonly processes: Pick<Processes, 'poke'>
  readonly prs: Pick<LinkedPrs, 'adopt'>
  readonly queue: Pick<PromptQueue, 'giveBack'> & { readonly server: Pick<PromptQueue['server'], 'reset'> }
  readonly sheets: Pick<PromptSheets, 'dropAll'>
  readonly sidebar: Pick<Sidebar, 'adopt'>
  readonly title: Pick<SessionTitle, 'adopt'>
  readonly transcript: Pick<Transcript, 'entries' | 'inflight' | 'load' | 'reset'>
  /** Reads the adopted conversation's compactions in the background and shows them where they happened. */
  restoreCompactions(): void
  /** Reads the adopted session's busy_input_mode into the state. */
  readBusyMode(): void
  /** Asks the gateway to stream session `sid`'s reasoning. */
  showThoughts(sid: LiveSessionId): void
  /** Tells the plugin this pane shows `now` (its commands get this pane), no longer `before`. */
  markViewer(now: SessionRef, before: SessionIds): void
  /** Records the shown session as this Tern pane's, which `hermes tern` resumes after the pane's program dies. */
  markPane(id: DurableSessionId): void
  /** Tells Tern the session's folder (OSC 7), when it moved. */
  reportCwd(): void
  /** The status warning shown last is the last session's. */
  forgetStatusNote(): void
  /** A history image landed: its card redraws. */
  imageLanded(call: ToolCall): void
  /** Asks for a render. */
  changed(): void
}

/** The steps of an adopt, in the order they run. */
export function adoptSteps(host: AdoptHost): readonly Adoptable[] {
  const { state, transcript } = host

  return [
    // The ids first: every step after reads the adopted session.
    {
      adopt: ({ previous, ref }) => {
        if (ref.live !== previous.live) {
          // The model pick they waited for goes with the old runtime session.
          host.queue.giveBack()
        }

        state.ref = ref
      }
    },
    {
      adopt: ({ previous, r, ref }) => {
        const other = ref.live !== previous.live
        // One step, so nothing of the last session's transcript outlives it: its entries, live
        // turn, reason line, and (another session's) counters and compactions.
        transcript.reset({ session: other ? 'other' : 'same', usage: r.info?.usage ?? undefined })

        if (other) {
          state.busyMode = 'queue'
        }

        if (durable(ref) !== durable(previous)) {
          // Another conversation: its approvals and questions are not this one's. A reattach keeps
          // them (a lost connection leaves no live id, so `other` cannot tell), and the resume sorts them.
          host.sheets.dropAll()
        }
      }
    },
    // Read on every adopt: a reconnect may land on a gateway whose config changed.
    { adopt: () => host.readBusyMode() },
    // The session's own queue, from the snapshot (a reattach's rows of this pane become read-only rows).
    { adopt: ({ r }) => host.queue.server.reset(pendingRows(r.info)) },
    { adopt: ({ ref }) => host.showThoughts(ref.live) },
    {
      adopt: ({ previous, ref }) => {
        // This pane shows the session now: the plugin's Python half gives its commands this pane.
        host.markViewer(ref, previous)
        host.markPane(durable(ref))
      }
    },
    {
      adopt: ({ r }) => {
        // A snapshot without info leaves none: the last session's folder, model and branch are not this one's.
        state.info = r.info ?? null
        state.usage = r.info?.usage ?? null
      }
    },
    // Another session: its own name (or none yet) on the tab.
    { adopt: ({ r }) => host.title.adopt(typeof r.info?.title === 'string' ? r.info.title : undefined) },
    { adopt: () => host.reportCwd() },
    {
      adopt: ({ r }) => {
        // A resumed session may be mid-turn: Esc Esc stops it and new prompts go as busy_input_mode says.
        host.activity.set(busyFrom(r))
        // The last session's notices and status lines are not this one's.
        host.notices.reset()
        host.activity.endCompaction()
        host.forgetStatusNote()
      }
    },
    // The last session's children are not this one's: a poll in flight for them drops its answer.
    { adopt: ({ ref }) => host.agents.adopt(ref.live) },
    {
      adopt: ({ r }) => {
        if (r.messages?.length) {
          transcript.load(r.messages)
          host.agents.scan()
          host.media.showAll(transcript.entries, call => host.imageLanded(call))
          // The history leaves the compactions out; they fill in once read, after the transcript shows.
          host.restoreCompactions()
        }
      }
    },
    {
      adopt: ({ ref }) => {
        // The new session's processes, PRs and git state (and none of the last one's), and its open connect cards.
        host.processes.poke()
        host.connect.watch()
        host.prs.adopt()
        host.sidebar.adopt(ref.live)
        host.automation.adopt(ref.live)
      }
    },
    {
      adopt: ({ r }) => {
        if (r.inflight) {
          transcript.inflight(r.inflight, host.activity.busy?.startedAt)
        }
      }
    },
    // A connect card the session's tool still waits on comes back on its call (after the turn's
    // rows: a row the history lacks is added to the running turn).
    { adopt: ({ r, ref }) => host.connect.restore(r.pending_connection, ref.live) },
    {
      // The user switched: the session left and the one shown now are seen and acted in up to now
      // (home/: what runs after that ran on its own). A new session shows the home: its list is read afresh.
      adopt: ({ previous, ref }) => {
        host.home.touch([previous.live ?? '', previous.stored ?? '', ref.live, ref.stored ?? ''])

        if (isFresh(transcript.entries)) {
          void host.home.refresh()
        }
      }
    },
    { adopt: () => host.changed() }
  ]
}

/** Runs each step of an adopt, in order. */
export function adoptAll(steps: readonly Adoptable[], a: Adoption) {
  for (const step of steps) {
    step.adopt(a)
  }
}

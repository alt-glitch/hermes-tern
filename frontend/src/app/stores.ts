// What the chat pane is made of: every store, made in the order they depend on each other, and
// wired to each other, to the app's ports (the sheets' and the title's host) and to the actions.
// The actions are made last, over these stores, so a store reaches them through `act()` when it
// calls back; each closure here reads what it calls when it runs, never while the stores are made.

import type { GatewayClient } from '@hermes/shared/gateway-client'
import { dismissPromptSuggestion, offeredPromptSuggestion } from '@hermes/shared/prompt-suggestion'

import { Agents } from '../agents/store.js'
import { Hud } from '../chrome/hud.js'
import { NoticeStrip } from '../chrome/notices.js'
import { Reconnect } from '../chrome/reconnect.js'
import { Sidebar } from '../chrome/sidebar.js'
import { Theme } from '../chrome/theme.js'
import { TrayState } from '../chrome/tray.js'
import { dispatched } from '../commands/slash.js'
import type { LaunchEnv } from '../config/env.js'
import { ConnectWatcher } from '../connections/watcher.js'
import { Disposables } from '../core/disposables.js'
import type { StoredSessionId } from '../core/ids.js'
import { Attachments } from '../draft/attachments.js'
import { Composer } from '../draft/composer.js'
import type { Presses } from '../draft/keys.js'
import type { Warned } from '../gateway/handlers/chrome.js'
import { isFresh } from '../home/model.js'
import { HomeStore } from '../home/store.js'
import { homeActions, homeView } from '../home/wire.js'
import { Media } from '../media.js'
import type { BackgroundProcess, NoticeEntry, Subagent } from '../model.js'
import { Completion } from '../overlays/completion.js'
import { OverlayStack } from '../overlays/overlay.js'
import { Cron } from '../processes/cron.js'
import { Processes } from '../processes/store.js'
import { withClipboardImage } from '../hermes/clipboardImage.js'
import { Viewer } from '../hermes/viewer.js'
import { gatewayAuthor } from '../processes/widgets/author.js'
import { chartMemory } from '../processes/widgets/memory.js'
import { PromptSheets } from '../prompts/sheets.js'
import { LinkedPrs } from '../prs/linked.js'
import { linkedPullRequests, LINKS_CHANGED } from '../prs/links.js'
import { prList, writePrList } from '../prs/listFile.js'
import { openUrl } from '../prs/open.js'
import { adoptSteps } from '../session/adopt.js'
import { Automation } from '../session/automation.js'
import { SessionLifecycle } from '../session/lifecycle.js'
import { markPane, writeSessionFile } from '../session/pane.js'
import { ProgramStatus } from '../session/programStatus.js'
import { SessionState } from '../session/state.js'
import { showThoughts } from '../session/thoughts.js'
import { SessionTitle } from '../session/title.js'
import type { SettingsSource } from '../settings.js'
import type { SurfaceHost } from '../surface/host.js'
import { Transcript } from '../transcript/store.js'
import { Activity } from '../turn/activity.js'
import { PromptQueue } from '../turn/queue.js'
import { canGo, canSwitch, joins, PromptRouter } from '../turn/router.js'
import { agentFinishedLine, processExitedLine } from '../view/backgroundLines.js'
import type { WelcomeContext } from '../view/welcome.js'

import type { AppActions } from './actions.js'
import type { ChatPorts } from './ports.js'

/** What the stores are made over: the outside parties, what entry.ts read at startup, the app's later parts. */
export interface StoresDeps {
  readonly gw: GatewayClient
  readonly version: string
  readonly launch: LaunchEnv
  readonly settings: SettingsSource
  /** The actions, made over these stores: read only when a store calls back. */
  act(): AppActions
  /** The surface run() opens. */
  surface(): SurfaceHost
}

/**
 * Every store of the chat pane: App lends some as ports, and the actions, the frame and the
 * gateway's handlers take the rest.
 */
export type ChatStores = ReturnType<typeof chatStores>

/** Makes every store of the chat pane over `chat`'s ports, in the order they depend on each other. */
export function chatStores(chat: ChatPorts, { act, gw, launch, settings, surface, version }: StoresDeps) {
  const changed = () => chat.changed()
  const saved = settings.load()
  const jobCharts = saved.jobCharts !== false
  /** What is turned on in /experiments; each is off until the user turns it on. */
  const experiments = { home: saved.home === true }
  /** The open session: its ids, info, usage and busy-input mode; every write renders. */
  const session = new SessionState(changed)
  /** Tells the plugin which session this pane shows (hermes/viewer.ts). */
  const viewer = new Viewer(gw)
  const transcript = new Transcript()
  /** The home briefing in the opening card (home/): the sessions it lists, its notes, layout and seen times. */
  const home = new HomeStore({
    changed,
    current: () => [session.ref.live ?? '', session.ref.stored ?? ''],
    enabled: () => experiments.home,
    gw,
    visible: () => isFresh(transcript.entries)
  })
  /** The working line's busy state and the compaction phase: their one owner. */
  const activity = new Activity()
  /** What the subagent, process and automation stores read of the app: the shown runtime id on each use. */
  const live = {
    // Background work this pane saw run ended: a line in the transcript, where the turn is now.
    agentFinished: (a: Subagent) => {
      const line = agentFinishedLine(a)
      transcript.event(line.text, line.tone)
    },
    processEnded: (p: BackgroundProcess) => {
      const line = processExitedLine(p)
      transcript.event(line.text, line.tone)
    },
    changed,
    gw,
    // A command's dispatch envelope from outside a typed command (a goal or loop sheet's button).
    runDispatch: (raw: unknown, title: string) => dispatched(raw, act().slash, { arg: '', title }),
    get sid() {
      return session.ref.live
    },
    transcript
  }
  /** Images tool calls showed, a URL's bytes fetched once and sent as a blob. */
  const media = new Media({ blob: (bytes, mime) => act().blob(bytes, mime) })
  /** The session's subagents, followed while they run (Task cards, the pill, the hub). */
  const agents = new Agents(live)
  /**
   * The session's background processes (the shells pill, the Background sheet, background cards),
   * with live charts unless settings.json's `jobCharts` is false.
   */
  const processes = new Processes(live, { author: gatewayAuthor(gw, () => session.ref.live), enabled: () => jobCharts, memory: chartMemory() })
  const cron = new Cron(chat)
  const sidebar = new Sidebar(chat)
  /** The session's standing /goal and /loop (the dock line above the pills and its sheets). */
  const automation = new Automation(live)
  /** The session's title, as Hermes names it: on the status strip and the tab. */
  const title = new SessionTitle(chat)
  /** The pills above the composer: the one holding the keys, and the todo panel's fold. */
  const hud = new Hud({ changed, open: pill => act().openPill(pill) })
  /** The conversation's linked PRs, kept in the pane's list file for Tern's `prs` plugin (prs/listFile.ts). */
  const prs = new LinkedPrs({
    changed: linked => {
      writePrList(launch.pane, prList(session.ref.stored ?? '', session.info?.cwd || launch.cwd, linked))
      changed()
    },
    guideWritten: ref => act().openPrs(ref, 'guide'),
    links: sid => linkedPullRequests(gw, sid),
    sid: () => session.ref.live
  })
  // A link tool changed this conversation's links (a subagent's, which this transcript never sees).
  gw.on('event', (ev: { type: string }) => {
    if (ev.type === LINKS_CHANGED) {
      prs.relink()
    }
  })
  const composer = new Composer()
  /** The open overlays; a modal one takes the keys from the completion list. */
  const stack = new OverlayStack({
    changed,
    closed: overlay => sheets.closed(overlay),
    opened: overlay => {
      if (overlay.modal) {
        // The sheet owns the keys now: a list or reply for the composer would only land under it.
        completion.dismiss()
      }
    }
  })
  /** Timers with no field of their own (a compaction's summary read, the quit's detach wait). */
  const timers = new Disposables()
  /** The last lone Esc and the first Ctrl+C of a quit, for the double presses. */
  const presses: Presses = { esc: 0, exit: 0 }
  /** The prompt sheets the gateway's questions opened, and their approval-queue ids. */
  const sheets = new PromptSheets(chat)
  /** The connect cards the gateway opens, answered through it. */
  const connect = new ConnectWatcher({
    changed,
    closeOverlay: overlay => stack.close(overlay),
    gw,
    openOverlay: overlay => stack.open(overlay),
    openUrl,
    sid: () => session.ref.live,
    transcript
  })
  /** The gateway connection: down until the next gateway.ready, and its redial line. */
  const reconnect = new Reconnect(chat)
  /** The backend warnings shown already (stray output, the last status warning), so each stays one line. */
  const warned: Warned = { protocol: false, status: undefined }
  /** The gateway's keyed notices (credits, a slow start); the newest rides the status strip. */
  const notices = new NoticeStrip(chat)
  /** Native Tern `omp.tray` peek and dismissal state. */
  const tray = new TrayState(changed)
  /** The draft's images, those still uploading, and the launcher's startup image. */
  const attachments = new Attachments(
    {
      attachToHead: image => queue.attachToHead(image),
      blob: (bytes, mime) => act().blob(bytes, mime),
      changed,
      cwd: () => session.info?.cwd || launch.cwd,
      gw,
      launchCwd: launch.cwd,
      note: (text, tone) => transcript.notice(text, tone),
      sid: () => session.ref.live
    },
    { clipboard: use => withClipboardImage(use, launch.hermes), startup: launch.image }
  )
  /** The prompts waiting behind the turn: held here, and the shared gateway's queue for this session. */
  const queue: PromptQueue = new PromptQueue({
    busy: () => Boolean(activity.busy),
    canDrain: held => canGo(act().gates(), held),
    joins: held => joins(act().gates(), held),
    changed,
    gw,
    restore: prompt => act().restore(prompt),
    send: held => router.go(held),
    ticket: () => session.ticket(),
    transcript
  })
  /** Where each prompt goes: sent, the busy path, behind the turn, or held. */
  const router: PromptRouter = new PromptRouter({
    activity,
    changed,
    gates: () => act().gates(),
    gw,
    queue,
    restore: prompt => act().restore(prompt),
    ticket: () => session.ticket(),
    transcript
  })
  const shared = {
    activity,
    agents,
    automation,
    changed,
    composer,
    connect,
    hud,
    media,
    notices,
    overlays: stack.items,
    presses,
    processes,
    prs,
    queue,
    reconnect,
    session,
    sheets,
    sidebar,
    state: session,
    timers,
    title,
    transcript
  }
  /** Which session the pane shows and how it switches: views, held requests, and the steps each adopt runs in order. */
  const life = new SessionLifecycle(
    {
      attachStartup: sid => act().attachStartupImage(sid),
      awaitingStartup: () => attachments.awaitingStartup,
      canSwitch: () => canSwitch(act().gates()),
      changed,
      drain: () => queue.drain(),
      gw,
      launch,
      rename: (sid, text) => title.rename(sid, text),
      shownElsewhere: id => viewer.shown(id),
      request: req => act().onRequest(req),
      sheets,
      state: session,
      transcript
    },
    adoptSteps({
      ...shared,
      forgetStatusNote: () => {
        warned.status = undefined
        tray.clear()
      },
      home,
      imageLanded: call => act().imageLanded(call),
      markPane: id => {
        markPane(launch, id)
        writeSessionFile(launch, id)
      },
      markViewer: (now, before) => viewer.show(now, before),
      readBusyMode: () => void act().readBusyMode(),
      reportCwd: () => act().reportCwd(),
      restoreCompactions: () => void act().restoreCompactions(),
      showThoughts: sid => showThoughts({ gw, notice: (text, tone) => chat.notice(text, tone), settings }, sid)
    })
  )
  /** Whose colors the surface wears, and the gateway's skin. */
  const theme = new Theme({ settings, stylesheet: (name, css) => surface().stylesheet(name, css) }, saved.theme ?? 'tern')
  const completion = new Completion(chat, gw, () => session.ref.live, {
    dismiss: () => {
      session.suggestion = dismissPromptSuggestion(session.suggestion)
    },
    offered: () => offeredPromptSuggestion(session.suggestion, {
      blocked: !session.ref.live || life.switching || stack.items.at(-1)?.modal === true || Boolean(hud.focused),
      busy: Boolean(activity.busy || activity.compacting || queue.count()),
      hasDraft: Boolean(composer.text || attachments.any || composer.browsing)
    })
  })
  const welcome: WelcomeContext = { version: version && version !== 'unknown' ? `v${version}` : '' }
  const homeWiring = { changed, composer, home, notice: (text: string, tone?: NoticeEntry['tone']) => chat.notice(text, tone), resume: (id: StoredSessionId) => chat.resume(id), submit: (text: string) => act().submit(text) }
  /** The home as each frame draws it (app/frame.ts), with its controls bound once; none while its experiment is off. */
  const drawHome = homeView(homeWiring, homeActions(homeWiring))
  const homeAt = (now: number) => (experiments.home ? drawHome(now) : undefined)
  /** Turns experiment `name` on or off now and keeps it for the next launch (/experiments). */
  const setExperiment = (name: keyof typeof experiments, on: boolean) => {
    experiments[name] = on
    settings.save({ [name]: on })

    if (on && isFresh(transcript.entries)) {
      void home.refresh()
    }

    changed()
  }
  /** The run status Tern shows on the pane and notifies about (OSC 7501), read after every frame. */
  const programStatus = new ProgramStatus()

  return { ...shared, attachments, completion, cron, experiments, home, homeAt, life, setExperiment, programStatus, router, stack, theme, tray, viewer, warned, welcome }
}

/** Stops what the stores run on their own: every timer, the polls and the sidebar's reads. */
export function disposeStores(s: ChatStores) {
  s.timers.dispose()
  s.connect.dispose()
  s.notices.dispose()
  s.reconnect.dispose()
  s.title.dispose()
  s.agents.dispose()
  s.processes.dispose()
  s.sidebar.dispose()
  s.cron.dispose()
  s.home.dispose()
}

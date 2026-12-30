// The app: one inline Tern surface (role `omp.session`, so Tern's chat styles
// apply) over one tui_gateway session. Gateway events fold into the
// transcript, keys go to the top overlay or the composer, and every change
// schedules one frame of the whole view (app/frame.ts); the SDK diffs it into
// frame ops. App is the composition root: it makes the stores (app/stores.ts)
// and the actions over them (app/actions.ts), lends them as ChatPorts, and
// runs the pane until it quits.

import type { ScrollTo, Session } from '@stencil-hq/tern'
import type { GatewayClient } from '@hermes/shared/gateway-client'

import logo from '../../assets/logo.png'
import type { Agents } from '../agents/store.js'
import type { Sidebar } from '../chrome/sidebar.js'
import { sessionHost } from '../commands/host.js'
import type { SessionHost } from '../commands/session.js'
import { type LaunchEnv, readLaunchEnv } from '../config/env.js'
import { errorText } from '../core/errors.js'
import { entryId, type StoredSessionId } from '../core/ids.js'
import { RenderScheduler } from '../core/scheduler.js'
import { onKey } from '../draft/keys.js'
import { followGateway } from '../gateway/follow.js'
import type { LinkedPrs } from '../prs/linked.js'
import type { PrRef } from '../prs/links.js'
import { forgetPrList } from '../prs/listFile.js'
import type { NoticeEntry } from '../model.js'
import { loadCaps } from '../modelCaps.js'
import { openHelp } from '../overlays/help.js'
import { modelUpdated } from '../overlays/models.js'
import type { Overlay } from '../overlays/overlay.js'
import type { Cron } from '../processes/cron.js'
import type { Processes } from '../processes/store.js'
import type { Automation } from '../session/automation.js'
import { applyEffort } from '../session/effort.js'
import { forgetPane } from '../session/pane.js'
import type { SessionState } from '../session/state.js'
import { fileSettings, type SettingsSource, type ThemeMode } from '../settings.js'
import { onTernEvent } from '../surface/actions.js'
import { INPUT_ID, SurfaceHost } from '../surface/host.js'
import { runInput } from '../surface/input.js'
import type { Transcript } from '../transcript/store.js'
import type { Busy } from '../turn/activity.js'
import { IMAGE_ONLY_PROMPT } from '../turn/prompt.js'
import { STYLES } from '../view/styles.js'
import { noticeSink, onCardFault } from '../view/tools/faults.js'
import { busyLabel, preparingLabel } from '../view/workLogModel.js'

import { AppActions } from './actions.js'
import { drawFrame, type FrameCx } from './frame.js'
import type { ChatPorts } from './ports.js'
import { type ChatStores, chatStores, disposeStores } from './stores.js'

/** How long quitting waits for the sessions to detach. */
const QUIT_DETACH_MS = 1500

/** Runs the Tern frontend until the user quits; resolves the exit code. */
export class App implements ChatPorts {
  // The stores the ports lend (ChatPorts; app/stores.ts says what each one holds).
  readonly session: SessionState
  readonly transcript: Transcript
  readonly agents: Agents
  readonly processes: Processes
  readonly cron: Cron
  readonly sidebar: Sidebar
  readonly automation: Automation
  readonly prs: LinkedPrs
  readonly overlays: Overlay[]
  /** Every store, the ports' among them: entry.ts and the tests reach the rest here, a module through its ports. */
  readonly stores: ChatStores
  readonly #renders = new RenderScheduler(() => this.#frame())
  #done = Promise.withResolvers<number>()
  readonly #tern: Session
  readonly #gw: GatewayClient
  readonly #launch: LaunchEnv
  /** What the user starts and the stores call back into, bound once. */
  readonly #act: AppActions
  #surface!: SurfaceHost
  /** What each frame draws from (app/frame.ts); set once run() opened the surface. */
  #view: FrameCx | undefined
  /** The last turn end the home was told this pane showed. */
  #seenEnd: object | undefined
  /** The last prompt the home was told the user sent here. */
  #touchedBy: object | undefined

  /** `launch` and `settings` are what entry.ts read once at startup; unset, each reads its default. */
  constructor(tern: Session, gw: GatewayClient, version: string, { launch = readLaunchEnv(), settings = fileSettings() }: { launch?: LaunchEnv; settings?: SettingsSource } = {}) {
    this.#tern = tern
    this.#gw = gw
    this.#launch = launch
    const s = chatStores(this, { act: () => this.#act, gw, launch, settings, surface: () => this.#surface, version })
    this.stores = s
    this.session = s.session
    this.transcript = s.transcript
    this.agents = s.agents
    this.processes = s.processes
    this.cron = s.cron
    this.sidebar = s.sidebar
    this.automation = s.automation
    this.prs = s.prs
    this.overlays = s.overlays
    this.#act = new AppActions({ ...s, chat: this, gw, launch, surface: () => this.#surface, tern })
  }

  /** The running turn (or a send's `{!cmd}`s), null when idle. */
  get busy(): Busy | null {
    return this.stores.activity.busy
  }

  /** The gateway, for overlays that issue their own RPCs. */
  get gw(): GatewayClient {
    return this.#gw
  }

  /** Whose colors the surface wears (`/theme`). */
  get theme(): ThemeMode {
    return this.stores.theme.mode
  }

  async run(): Promise<number> {
    const s = this.stores
    this.#surface = new SurfaceHost(this.#tern, 'hermes', STYLES)
    this.#view = {
      ...s,
      actions: this.#act.dock,
      aside: () => this.#tern.caps.features.includes('aside'),
      copies: this.#act,
      note: text => this.#note(text),
      surface: this.#surface,
      trayEnabled: () => this.#tern.caps.features.includes('tray')
    }
    s.theme.apply()
    // A card that throws draws as the generic one, and the pane says so once per tool name.
    onCardFault(noticeSink(text => this.notice(text, 'warning')))

    if (this.#tern.caps.features.includes('blobs')) {
      s.welcome.logo = this.#tern.blob(logo, 'image/png')
    }

    this.transcript.push({ id: entryId('welcome'), kind: 'welcome' })

    // `hermes -q …`: the launcher's query is the first prompt, sent literally once the first session is adopted.
    const query = this.#launch.query

    if (query || s.attachments.awaitingStartup) {
      s.queue.hold({ images: [], kind: 'app', text: query || IMAGE_ONLY_PROMPT })
    }

    followGateway(this.#gw, {
      ...s,
      changedStream: kind => this.#renders.requestStream(kind),
      checkFigures: p => this.#act.figures.afterReply(p),
      drain: () => s.queue.drain(),
      eventLog: this.#launch.eventLog,
      gw: this.#gw,
      labels: { busy: busyLabel, preparing: preparingLabel },
      modelUpdated: r => modelUpdated(this, r),
      reportCwd: () => this.#act.reportCwd(),
      request: req => this.#act.onRequest(req),
      setCompacting: on => this.#act.setCompacting(on),
      showImage: call => this.#act.showImage(call),
      sid: () => this.session.ref.live,
      summarize: delay => this.#act.summarize(delay)
    })
    this.processes.poke()
    this.#frame()
    this.#surface.focus(INPUT_ID)
    // The model picker's first open finds its rows here; a second in, so it delays nothing of the start.
    s.timers.timeout(() => void loadCaps(this.#gw, this.session.ref.live), 1000)
    // Keys and Tern events until the pane closes, each followed by a render; then the app quits.
    void runInput(this.#tern, {
      after: () => this.changed(),
      onError: error => this.transcript.notice(`Input failed: ${errorText(error)}`, 'error'),
      onEvent: event => onTernEvent(event, this.#act.events),
      onKey: key => onKey(key, this.#act.keys, this.overlays.at(-1))
    }).then(() => this.#end())

    const code = await this.#done.promise
    s.home.see([this.session.ref.live ?? '', this.session.ref.stored ?? ''])
    // Bounded, as Ink's deferExitForClose: a dead socket must not hold the terminal. The plugin hears
    // that this pane stops showing the session (bounded too; a dead pane counts for nothing anyway).
    await Promise.all([
      s.viewer.leave(this.session.ref),
      Promise.race([s.life.leaveAll('tui_shutdown'), new Promise(resolve => s.timers.timeout(() => resolve(undefined), QUIT_DETACH_MS))])
    ])
    this.dispose()
    // The record goes before the pane hands the terminal back: a `done` would outlive the session.
    s.programStatus.clear()
    await this.#tern.close()
    this.#gw.kill('exit')

    return code
  }

  /**
   * Stops what the pane runs on its own: every timer, the stores' polls and the sidebar's reads.
   * Quitting calls it once the sessions detached (or the wait gave up), before Tern closes.
   */
  dispose() {
    this.#renders.dispose()
    this.#act.dispose()
    disposeStores(this.stores)
  }

  /** One frame of the whole view, once run() opened the surface, and the run status it shows. */
  #frame() {
    if (this.#view) {
      drawFrame(this.#view)
      this.#reportStatus()
    }
  }

  /** Tells Tern whether the session works, waits on the user, finished or failed (OSC 7501). */
  #reportStatus() {
    const s = this.stores
    const last = this.transcript.entries.findLast(e => e.kind === 'turn')

    const ids = [this.session.ref.live ?? '', this.session.ref.stored ?? '']
    // A prompt the user sent is them at the keys: what the session does after it, it does on its own.
    const prompt = this.transcript.entries.findLast(e => e.kind === 'user')

    if (prompt && prompt !== this.#touchedBy) {
      this.#touchedBy = prompt
      s.home.touch(ids)
    }

    // A reply this pane showed is seen: the home's last-look section lists only what finished unwatched.
    if (last?.end && last.end !== this.#seenEnd) {
      this.#seenEnd = last.end
      s.home.see(ids)
    }

    s.programStatus.sync({
      lastTurn: last?.end,
      sid: this.session.ref.live,
      waiting: s.sheets.waiting(),
      working: Boolean(s.activity.busy || s.activity.compacting)
    })
  }

  open(overlay: Overlay) {
    this.stores.stack.open(overlay)
  }

  close(overlay: Overlay) {
    this.stores.stack.close(overlay)
  }

  changed() {
    this.#renders.request()
  }

  /** A notice in the transcript, rendered now. */
  notice(text: string, tone?: NoticeEntry['tone']) {
    this.transcript.notice(text, tone)
    this.changed()
  }

  /** An error nothing caught (a rejected promise no caller awaited): shown, so the pane lives on. */
  fault(reason: unknown) {
    this.notice(`Unexpected error: ${errorText(reason)}`, 'error')
  }

  attachClipboardImage(quiet: boolean): Promise<void> {
    return this.stores.attachments.fromClipboard(quiet)
  }

  /** `/image <path>`: attaches that image file (resolved against the session's folder) to the next prompt. */
  attachImagePath(raw: string): Promise<void> {
    return this.stores.attachments.fromPath(raw)
  }

  toggleSidebar() {
    this.#act.toggleSidebar()
  }

  reveal(id: string) {
    this.#surface.reveal(id, 'start')
  }

  scroll(id: string, to: ScrollTo) {
    this.#surface.scroll(id, to)
  }

  openPrs(pick?: PrRef) {
    this.#act.openPrs(pick)
  }

  openAgent(id: string): Promise<void> {
    return this.#act.openAgent(id)
  }

  openHelp(): Promise<void> {
    return openHelp(this)
  }

  /** The user quits (Ctrl+C twice, Ctrl+D, /quit): a later `hermes tern` in this pane starts a new session. */
  quit(code = 0) {
    forgetPane(this.#launch)
    forgetPrList(this.#launch.pane)
    this.#end(code)
  }

  /**
   * The app ends. Input that stops on its own (the pane closed, a signal) ends it here and keeps the
   * pane's session, which `hermes tern` resumes if it starts again in the pane.
   */
  #end(code = 0) {
    this.#done.resolve(code)
  }

  control(): SessionHost {
    return sessionHost(this.#act.host)
  }

  newSession(title?: string): Promise<void> {
    return this.stores.life.newSession(title)
  }

  resume(id: StoredSessionId): Promise<void> {
    return this.stores.life.resume(id)
  }

  /** A message's right-click Save as note: `text` becomes a sticky note on the home screen. */
  #note(text: string) {
    if (this.stores.home.addNote(text)) {
      this.notice('Saved as a note. It sticks to the home screen of a new chat.')
    }
  }

  get experiments(): { readonly home: boolean } {
    return this.stores.experiments
  }

  setExperiment(name: 'home', on: boolean) {
    this.stores.setExperiment(name, on)
  }

  setTheme(mode: ThemeMode) {
    this.stores.theme.set(mode)
    this.changed()
  }

  setEffort(value: string, scope: 'global' | 'session'): Promise<void> {
    return applyEffort(this, value, scope)
  }

  releasePrompts(taken: boolean) {
    const { queue } = this.stores

    if (!taken) {
      queue.giveBack()
    }

    queue.drain()
  }
}

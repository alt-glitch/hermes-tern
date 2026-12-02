// Ephemeral UI state for Tern's native `omp.tray` (live subagent & background job cards above the
// composer): which card's closer-look (`peek`) is open, and which settled cards the user dismissed.

import type { ActionEvent } from '@stencil-hq/tern'

import type { Subagent } from '../model.js'

/** Actions emitted by `omp.tray` and buttons inside `omp.tray.peek`. */
export interface TrayActions {
  onTray?: Readonly<Record<string, (ev: ActionEvent) => void>> | undefined
  onOpenAgent?(id: string): void
  onStopAgent?(id: string): void
  onOpenProcess?(id: string): void
  onKillProcess?(id: string): void
}

/** What the tray keeps across frames until the user changes it or switches sessions. */
export class TrayState {
  #peek: string | undefined
  readonly #dismissed = new Set<string>()
  readonly #changed: () => void

  constructor(changed: () => void) {
    this.#changed = changed
  }

  /** The currently peeked card `ref`, if any. */
  get peek(): string | undefined {
    return this.#peek
  }

  /** Opens or closes a card's closer-look peek (`undefined` or empty closes it). */
  setPeek(ref: string | undefined) {
    const next = ref || undefined

    if (next === this.#peek) {
      return
    }

    this.#peek = next
    this.#changed()
  }

  /** Marks a settled card `ref` dismissed so it leaves the tray. */
  dismiss(ref: string) {
    if (!ref) {
      return
    }

    this.#dismissed.add(ref)

    if (this.#peek === ref) {
      this.#peek = undefined
    }

    this.#changed()
  }

  /** Whether `ref` was dismissed by the user. */
  isDismissed(ref: string): boolean {
    return this.#dismissed.has(ref)
  }

  /** Resets peek and dismissed cards when switching sessions. */
  clear() {
    this.#peek = undefined
    this.#dismissed.clear()
  }
}

/** What `trayActions` reaches of the app when the user clicks or acts on `omp.tray`. */
export interface TrayActionHost {
  readonly tray: TrayState
  readonly agents: { all(): Subagent[]; follow(a: Subagent | undefined): void; stop(a: Subagent): Promise<boolean> }
  readonly processes: { kill(id: string): Promise<string | undefined> }
  openAgents(id?: string): void
  openProcess(id: string): void
}

/** Builds the `TrayActions` handler map for Tern's `omp.tray` node and peek buttons. */
export function trayActions(host: TrayActionHost): TrayActions {
  const refOf = (ev: ActionEvent) => (typeof ev.value === 'string' ? ev.value : '')
  const stopAgent = (id: string) => {
    const agent = host.agents.all().find(a => a.id === id)

    if (agent) {
      void host.agents.stop(agent)
    }
  }
  const openRef = (ev: ActionEvent) => {
    const ref = refOf(ev)
    host.tray.setPeek(undefined)

    if (ref.startsWith('agent:')) {
      host.openAgents(ref.slice('agent:'.length))
    } else if (ref.startsWith('job:')) {
      host.openProcess(ref.slice('job:'.length))
    }
  }
  const stopRef = (ev: ActionEvent) => {
    const ref = refOf(ev)

    if (ref.startsWith('agent:')) {
      stopAgent(ref.slice('agent:'.length))
    } else if (ref.startsWith('job:')) {
      void host.processes.kill(ref.slice('job:'.length))
    }
  }

  return {
    onKillProcess: id => void host.processes.kill(id),
    onOpenAgent: id => host.openAgents(id),
    onOpenProcess: id => host.openProcess(id),
    onStopAgent: stopAgent,
    onTray: {
      'agents.open': () => host.openAgents(),
      'tray.dismiss': ev => host.tray.dismiss(refOf(ev)),
      'tray.kill': stopRef,
      'tray.open': openRef,
      'tray.peek': ev => {
        const ref = refOf(ev)
        host.tray.setPeek(ref || undefined)
        host.agents.follow(ref.startsWith('agent:') ? host.agents.all().find(a => a.id === ref.slice('agent:'.length)) : undefined)
      },
      'tray.stop': stopRef,
      'tray.thread': openRef
    }
  }
}

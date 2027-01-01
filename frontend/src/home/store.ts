// The home briefing's state: the sessions it lists (read from the gateway while the home shows,
// once a minute), and what home.json keeps (the layout, the notes, the seen and touched times). Each change
// bumps `rev`, which the frame's memo compares, and asks for a render.

import { randomUUID } from 'node:crypto'

import { Disposables } from '../core/disposables.js'
import type { ListedSession } from '../hermes/sessionList.js'
import { Listing } from '../overlays/sessions/listing.js'
import type { Requester } from '../wire/rpc.js'

import { type HomeFile, homeFile, NOTE_MAX, readHome, updateHome } from './file.js'
import { type BucketId, type Briefing, briefing, type HomeMode } from './model.js'

/** How often the shown home reads the sessions again (and its clock moves on). */
export const REFRESH_MS = 60_000
/** How soon a failed read tries again (the gateway may still be starting). */
const RETRY_MS = 3_000
const RETRIES = 5

/** What the home reads with. */
export interface HomePorts {
  readonly gw: Requester
  changed(): void
  /** The open session's ids: it never lists on its own home. */
  current(): readonly string[]
  /** The home shows now (the session has no turn yet). */
  visible(): boolean
  /** The experiment is on (settings.json's `home`): off, the home reads, keeps and draws nothing. */
  enabled(): boolean
  /** The file; the profile's home.json by default. */
  readonly file?: string
  /** The clock; Date.now by default. */
  now?(): number
}

export class HomeStore {
  /** The rows of the last read. */
  rows: readonly ListedSession[] = []
  state: 'error' | 'loading' | 'ready' = 'loading'
  /** Bumps on every change the home draws. */
  rev = 0
  /** The conversation a click is resuming, until the resume lands or fails: a slow gateway can take a while. */
  opening: string | undefined
  /** The sections shown whole rather than folded to three rows. */
  readonly expanded = new Set<BucketId>()
  readonly #ports: HomePorts
  readonly #file: string
  readonly #timers = new Disposables()
  #saved: HomeFile
  #reading = false
  #retries = 0
  #memo: { rows: readonly ListedSession[]; saved: HomeFile; key: string; value: Briefing } | undefined

  constructor(ports: HomePorts) {
    this.#ports = ports
    this.#file = ports.file ?? homeFile()
    this.#saved = readHome(this.#file)
    const tick = setInterval(() => this.#tick(), REFRESH_MS)
    tick.unref?.()
    this.#timers.add(() => clearInterval(tick))
  }

  get mode(): HomeMode {
    return this.#saved.mode
  }

  get notes(): HomeFile['notes'] {
    return this.#saved.notes
  }

  /** The briefing at `now`, recomputed only when the rows, the file, the open session or the minute changed. */
  briefing(now: number): Briefing {
    const current = this.#ports.current()
    const key = `${Math.floor(now / REFRESH_MS)}\n${current.join('\n')}`
    const memo = this.#memo

    if (memo && memo.rows === this.rows && memo.saved === this.#saved && memo.key === key) {
      return memo.value
    }

    const value = briefing(this.rows, { seen: this.#saved.seen, touched: this.#saved.touched }, now, current)
    this.#memo = { key, rows: this.rows, saved: this.#saved, value }

    return value
  }

  /** Reads the sessions again; one read at a time, and a failure tries again a few times. */
  async refresh(): Promise<void> {
    if (this.#reading || this.#timers.disposed || !this.#ports.enabled()) {
      return
    }

    this.#reading = true
    const listing = new Listing({ changed: () => undefined, gw: this.#ports.gw, keep: s => s.messages > 0 }, {}, true)

    try {
      await listing.read()
      this.rows = listing.rows
      this.state = 'ready'
      this.#retries = 0
    } catch {
      this.state = this.rows.length ? 'ready' : 'error'

      if (this.#retries++ < RETRIES) {
        this.#timers.timeout(() => void this.refresh(), RETRY_MS)
      }
    } finally {
      this.#reading = false
    }

    this.#bump()
  }

  /** This frontend shows session `ids` now: later activity there is seen up to this moment. */
  see(ids: readonly string[]) {
    const known = ids.filter(Boolean)

    if (!known.length || !this.#ports.enabled()) {
      return
    }

    const at = this.#now()
    this.#write(h => ({ ...h, seen: { ...h.seen, ...Object.fromEntries(known.map(id => [id, at])) } }))
  }

  /**
   * The user acts in session `ids` now (sends a prompt, switches to it, catches up on it): it is
   * seen, and whatever it does after this ran on its own.
   */
  touch(ids: readonly string[]) {
    const known = ids.filter(Boolean)

    if (!known.length || !this.#ports.enabled()) {
      return
    }

    const times = Object.fromEntries(known.map(id => [id, this.#now()]))
    this.#write(h => ({ ...h, seen: { ...h.seen, ...times }, touched: { ...h.touched, ...times } }))
  }

  toggle(section: BucketId) {
    if (!this.expanded.delete(section)) {
      this.expanded.add(section)
    }

    this.#bump()
  }

  setMode(mode: HomeMode) {
    if (mode !== this.mode) {
      this.#write(h => ({ ...h, mode }))
    }
  }

  /** Keeps `text` as a note, newest first; returns false when it is empty. */
  addNote(text: string): boolean {
    const clean = text.trim().slice(0, NOTE_MAX)

    if (!clean || !this.#ports.enabled()) {
      return false
    }

    this.#write(h => ({ ...h, notes: [{ at: this.#now(), id: randomUUID(), text: clean }, ...h.notes] }))

    return true
  }

  /** Drops note `id`; returns it (for an undo), or undefined when it was gone. */
  dropNote(id: string): HomeFile['notes'][number] | undefined {
    const note = this.notes.find(n => n.id === id)

    if (note) {
      this.#write(h => ({ ...h, notes: h.notes.filter(n => n.id !== id) }))
    }

    return note
  }

  dispose() {
    this.#timers.dispose()
  }

  #tick() {
    if (this.#ports.visible() && this.#ports.enabled()) {
      void this.refresh()
    }
  }

  /** Applies `change` to the file (another pane's changes kept), then draws. */
  #write(change: (h: HomeFile) => HomeFile) {
    try {
      this.#saved = updateHome(this.#file, change)
    } catch {
      // A read-only home keeps the change for this pane only.
      this.#saved = change(this.#saved)
    }

    this.#bump()
  }

  /** Marks conversation `id` as being opened (undefined: none). */
  setOpening(id: string | undefined) {
    this.opening = id
    this.#bump()
  }

  #bump() {
    this.rev++
    this.#ports.changed()
  }

  #now(): number {
    return this.#ports.now?.() ?? Date.now()
  }
}

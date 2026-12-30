// What the home draws from and what its controls do: the contract between the home's state
// (store.ts, wire.ts) and its view (view/home.tsx).

import type { HomeNote } from './file.js'
import type { BucketId, Briefing, HomeMode } from './model.js'

/** What the home's controls do. */
export interface HomeActions {
  /** Resumes conversation `id` here. */
  open(id: string): void
  setMode(mode: HomeMode): void
  /** Shows every row of `section`, or folds it back to three. */
  toggle(section: BucketId): void
  /** Puts note `id`'s text in the composer. */
  useNote(id: string): void
  dropNote(id: string): void
  /** Keeps the composer's draft as a note. */
  saveDraft(): void
  /** Sends the catch-up prompt for what ran while nobody watched, here. */
  catchUp(): void
}

/** What the home draws from. */
export interface HomeCx {
  /** Bumps on every change; the card is rebuilt only when it moved. */
  readonly rev: number
  readonly mode: HomeMode
  readonly brief: Briefing
  readonly notes: readonly HomeNote[]
  readonly expanded: ReadonlySet<BucketId>
  /** The sessions were not read (yet): the sections say so instead of "all caught up". */
  readonly state: 'error' | 'loading' | 'ready'
  /** The composer holds text a note could keep. */
  readonly draft: boolean
  /** The conversation a click is resuming now. */
  readonly opening?: string | undefined
  readonly now: number
  readonly on: HomeActions
}

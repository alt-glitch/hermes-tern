// The home's controls over the app, and the HomeCx a frame draws: a click on a row resumes that
// conversation here, a note goes into the composer or out of the file, the draft becomes a note,
// and Catch me up sends the catch-up prompt for the runs nobody watched.

import type { Composer } from '../draft/composer.js'
import { errorText } from '../core/errors.js'
import { storedSessionId, type StoredSessionId } from '../core/ids.js'
import type { NoticeEntry } from '../model.js'
import { catchUpPrompt } from './catchup.js'
import type { HomeActions, HomeCx } from './cx.js'
import type { HomeStore } from './store.js'

/** What the home's controls reach of the app. */
export interface HomeWiring {
  readonly home: HomeStore
  readonly composer: Pick<Composer, 'set' | 'text'>
  resume(id: StoredSessionId): Promise<void>
  notice(text: string, tone?: NoticeEntry['tone']): void
  /** Sends `text` as the user's prompt in this pane. */
  submit(text: string): void
  changed(): void
  now?(): number
}

/** The most runs one catch-up names: the newest. */
const CATCH_UP_MAX = 12

/** The home's controls. */
export function homeActions(w: HomeWiring): HomeActions {
  return {
    catchUp: () => {
      const runs = w.home.briefing(w.now?.() ?? Date.now()).away.slice(0, CATCH_UP_MAX)

      if (!runs.length) {
        return
      }

      w.submit(catchUpPrompt(runs))
      // Caught up: they leave the list, until they work on unwatched again.
      w.home.touch(runs.flatMap(r => [r.id, r.conversation]))
    },
    dropNote: id => {
      w.home.dropNote(id)
    },
    open: id => {
      // One at a time: a second click while the first resume is in flight would race it.
      if (w.home.opening !== undefined) {
        return
      }

      w.home.setOpening(id)
      w.resume(storedSessionId(id))
        .catch((error: unknown) => w.notice(`Could not resume: ${errorText(error)}`, 'error'))
        .finally(() => w.home.setOpening(undefined))
    },
    saveDraft: () => {
      if (w.home.addNote(w.composer.text)) {
        w.composer.set('')
        w.changed()
      }
    },
    setMode: mode => w.home.setMode(mode),
    toggle: section => w.home.toggle(section),
    useNote: id => {
      const note = w.home.notes.find(n => n.id === id)

      if (note) {
        w.composer.set(note.text)
        w.changed()
      }
    }
  }
}

/** The home as a frame at `now` draws it; its revision also moves when the draft fills or empties (the Save button). */
export function homeView(w: HomeWiring, on: HomeActions): (now: number) => HomeCx {
  return now => {
    const draft = Boolean(w.composer.text.trim())

    return {
      brief: w.home.briefing(now),
      draft,
      expanded: w.home.expanded,
      mode: w.home.mode,
      notes: w.home.notes,
      now,
      on,
      rev: w.home.rev * 2 + (draft ? 1 : 0),
      opening: w.home.opening,
      state: w.home.state
    }
  }
}

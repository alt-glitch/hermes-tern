// The home's controls over the app, and the HomeCx a frame draws: a click on a row resumes that
// conversation here, a note goes into the composer or out of the file, the draft becomes a note.

import type { Composer } from '../draft/composer.js'
import { errorText } from '../core/errors.js'
import { storedSessionId, type StoredSessionId } from '../core/ids.js'
import type { NoticeEntry } from '../model.js'
import type { HomeActions, HomeCx } from './cx.js'
import type { HomeStore } from './store.js'

/** What the home's controls reach of the app. */
export interface HomeWiring {
  readonly home: HomeStore
  readonly composer: Pick<Composer, 'set' | 'text'>
  resume(id: StoredSessionId): Promise<void>
  notice(text: string, tone?: NoticeEntry['tone']): void
  changed(): void
}

/** The home's controls. */
export function homeActions(w: HomeWiring): HomeActions {
  return {
    dropNote: id => {
      w.home.dropNote(id)
    },
    open: id => {
      w.resume(storedSessionId(id)).catch((error: unknown) => w.notice(`Could not resume: ${errorText(error)}`, 'error'))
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
      state: w.home.state
    }
  }
}

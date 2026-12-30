// `/experiments`: features that are off until the user turns them on. Enter (or a click) flips
// the selected one at once; the choice is kept in settings.json for the next launch.

import type { Key, PickerItem } from '@stencil-hq/tern'

import type { ChatPorts } from '../app/ports.js'

import type { Overlay } from './overlay.js'
import { moveSelection } from './search.js'

/** What the experiments picker reaches of the app. */
export type ExperimentsHost = Pick<ChatPorts, 'close' | 'experiments' | 'open' | 'setExperiment'>

/** An experiment's name. */
export type Experiment = keyof ChatPorts['experiments']

const KEY = 'experiments'

const EXPERIMENTS: readonly (Omit<PickerItem, 'id'> & { id: Experiment })[] = [
  {
    detail: 'Catch me up, what needs you, today and sticky notes on a new chat',
    icon: 'sun',
    id: 'home',
    label: 'Home screen'
  }
]

export function isExperiment(v: string): v is Experiment {
  return EXPERIMENTS.some(e => e.id === v)
}

/** The rows, each marked On or Off. */
function rows(host: ExperimentsHost): PickerItem[] {
  return EXPERIMENTS.map(e => ({ ...e, badges: [host.experiments[e.id] ? { text: 'On', tone: 'success' } : { text: 'Off', tone: 'neutral' }] }))
}

/** Opens the experiments picker. */
export function openExperiments(host: ExperimentsHost) {
  let selected: Experiment = EXPERIMENTS[0]?.id ?? 'home'

  const flip = (item: string | undefined) => {
    if (item !== undefined && isExperiment(item)) {
      selected = item
      host.setExperiment(item, !host.experiments[item])
    }
  }

  const overlay: Overlay = {
    key: KEY,
    modal: true,
    cancel: () => host.close(overlay),
    node: () => (
      <picker
        actions={[
          { end: true, id: 'close', keys: ['esc'], label: 'Done' },
          { id: 'flip', keys: ['enter'], label: host.experiments[selected] ? 'Turn off' : 'Turn on', primary: true }
        ]}
        icon="sparkle"
        items={rows(host)}
        key={KEY}
        noun="experiments"
        onAction={{ close: () => host.close(overlay), flip: () => flip(selected) }}
        onActivate={ev => flip(ev.item)}
        onSelect={ev => {
          if (ev.item !== undefined && isExperiment(ev.item)) {
            selected = ev.item
          }
        }}
        selected={selected}
        size="md"
        title="Experiments"
      />
    ),
    onKey: (k: Key) => {
      if (k.name === 'escape') {
        host.close(overlay)
      } else if (k.name === 'enter' || k.name === 'space') {
        flip(selected)
      } else {
        const next = moveSelection(k, EXPERIMENTS.map(e => e.id), selected)

        if (next !== undefined && isExperiment(next)) {
          selected = next
        }
      }

      return true
    }
  }

  host.open(overlay)
}

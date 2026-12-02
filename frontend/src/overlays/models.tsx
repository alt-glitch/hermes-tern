// The model picker (`/model`, the composer's model chip): every configured
// provider's models in one `picker` sheet like omp's (search, a provider
// scope column, facts, a preview pane, the current model checked), switching
// the session's model with the gateway's `model` mutation as Ink's and Desktop's pickers do.
// Ctrl+S ("Save as default") also persists `model.provider` and `model.default` to config.yaml via
// `cli.exec` so new sessions start on the chosen model. The effort strip picks the reasoning effort
// to go with it (Ctrl+E steps it) and, for a model with a fast tier, Fast (Ctrl+F).

import type { ConfigSetResult, ModelOptionProvider } from '@hermes/shared/gateway-events'
import { modelSearchText } from '@hermes/shared/model-search-text'
import type { JSX, Key, KvItem, PickerColumn, PickerGroup, PickerItem, PickerScope } from '@stencil-hq/tern'

import type { ChatPorts } from '../app/ports.js'
import { optional } from '../core/assert.js'
import { errorText } from '../core/errors.js'
import { mutateSession, parseModelArg } from '../hermes/mutate.js'
import { providerDisplayNames } from '../hermes/providers.js'
import { rememberCaps } from '../modelCaps.js'
import { levelsFor } from '../session/effort.js'
import { setFast } from '../session/fast.js'
import { rpc } from '../wire/rpc.js'

import type { Overlay } from './overlay.js'
import { editQuery, hitRuns, moveSelection, rank } from './search.js'

/** What the model picker reaches of the app. */
export type ModelsHost = Pick<ChatPorts, 'changed' | 'close' | 'gw' | 'open' | 'session' | 'setEffort' | 'transcript'>

const KEY = 'models'
const ALL = 'all'

interface Row {
  id: string
  provider: ModelOptionProvider
  providerName: string
  model: string
}

interface Confirm {
  row: Row
  text: string
}

/** The shared gateway's one-time tokens for guarded model targets the user was asked about, by `sid value`. */
const confirmTokens = new Map<string, string>()

/** Persists the profile's default provider and model in config.yaml via `cli.exec`. */
async function saveDefaultModel(gw: ModelsHost['gw'], model: string, provider: string): Promise<void> {
  const steps: string[][] = [
    ...(provider ? [['config', 'set', 'model.provider', provider]] : []),
    ['config', 'set', 'model.default', model]
  ]

  for (const argv of steps) {
    const r = await rpc(gw, 'cli.exec', { argv })

    if (r?.blocked) {
      throw new Error(r.hint || `\`hermes ${argv.join(' ')}\` cannot run here.`)
    }

    if (r?.code) {
      throw new Error(r.output?.trim() || `\`hermes ${argv.join(' ')}\` exited with code ${r.code}.`)
    }
  }
}

interface MutatedModel {
  provider: string
  result: ConfigSetResult
}

/** A model switch: a revision-fenced `session.mutate operation=model`, shaped like `config.set`'s reply. */
async function mutateModel(host: ModelsHost, value: string, confirmed: boolean): Promise<MutatedModel> {
  const sid = host.session.ref.live
  const { payload } = parseModelArg(value)
  const key = `${sid} ${value}`
  const confirm = confirmed ? confirmTokens.get(key) : undefined
  confirmTokens.delete(key)
  const result = await mutateSession(host.gw, sid ?? '', 'model', { ...payload, ...(confirm ? { confirm } : {}) })

  if (result.status === 'confirmation_required' && typeof result.confirm === 'string' && !confirmed) {
    confirmTokens.set(key, result.confirm)

    return {
      provider: '',
      result: {
        confirm_required: true,
        key: 'model',
        ...(result.confirm_message === undefined ? {} : { confirm_message: result.confirm_message })
      } satisfies ConfigSetResult
    }
  }

  if (result.status === 'confirmation_required') {
    throw new Error(result.confirm_message || 'The model switch needs confirming again; try once more.')
  }

  const provider =
    typeof result['provider'] === 'string' && result['provider']
      ? result['provider']
      : (payload['provider'] ?? '')

  return {
    provider,
    result: { key: 'model', value: result.model ?? '' } satisfies ConfigSetResult
  }
}

/** Switches the session's model to `value` (`<model> [--provider <slug>] [--session] [--global]`); persists as default when `--global` is present. */
export async function switchModel(host: ModelsHost, value: string, confirmed = false): Promise<ConfigSetResult> {
  const { global } = parseModelArg(value)
  const { provider, result: r } = await mutateModel(host, value, confirmed)

  if (r.confirm_required) {
    return r
  }

  const model = typeof r.value === 'string' ? r.value : ''
  let saved = false
  let saveError = ''

  if (model) {
    host.session.info = { ...host.session.info, model }

    if (global) {
      try {
        await saveDefaultModel(host.gw, model, provider)
        saved = true
      } catch (error) {
        saveError = errorText(error)
      }
    }

    const suffix = saved ? ' and saved as default' : ''
    host.transcript.notice(
      r.deferred ? `Model switches to ${model}${suffix} from the next turn.` : `Switched to ${model}${suffix}.`
    )
  }

  if (saveError) {
    host.transcript.notice(`Could not save default model: ${saveError}`, 'error')
  }

  if (r.warning) {
    host.transcript.notice(r.warning, 'warning')
  }

  host.changed()

  return r
}

/** The switch the picker sends for a model row: this session's. */
export function pickerValue(model: string, provider: string): string {
  return `${model} --provider ${provider} --session`
}

/** Opens the model picker over the session; `global` starts with Save as default on. */
export function openModelPicker(host: ModelsHost, global = false) {
  let state: 'loading' | 'ready' | 'error' = 'loading'
  let message = ''
  let rows: Row[] = []
  let providers: { provider: ModelOptionProvider; name: string }[] = []
  let current = ''
  let query = ''
  let scope = ALL
  let selected: string | undefined
  /** The session's effort when the picker opened, and the one picked on the strip. */
  const startEffort = host.session.info?.reasoning_effort || ''
  let effort = startEffort || 'medium'
  /** Fast mode as the session has it, and whether the user flipped it here. */
  let fast = Boolean(host.session.info?.fast)
  let fastTouched = false
  let saveDefault = global
  let confirm: Confirm | null = null
  let busy = false
  /** The ids shown, in order, for ↑/↓. */
  let shown: string[] = []

  const load = async () => {
    state = 'loading'
    host.changed()

    try {
      const sid = host.session.ref.live
      const r = await rpc(host.gw, 'model.options', sid ? { session_id: sid } : {})
      const list = r.providers ?? []
      rememberCaps(list)
      const names = providerDisplayNames(list)
      providers = list.map((provider, i) => ({ name: names[i] ?? provider.name, provider }))
      rows = providers.flatMap(({ provider, name }) =>
        (provider.models ?? []).map(model => ({
          id: `${provider.slug}\t${model}`,
          model,
          provider,
          providerName: name
        }))
      )
      const currentProvider = list.find(p => p.is_current)?.slug ?? r.provider ?? ''
      current =
        rows.find(row => row.model === r.model && row.provider.slug === currentProvider)?.id ??
        rows.find(row => row.model === r.model)?.id ??
        ''
      selected = current || rows[0]?.id
      state = 'ready'
    } catch (error) {
      state = 'error'
      message = errorText(error)
    }

    host.changed()
  }

  const choose = async (id: string | undefined, confirmed = false) => {
    const row = rows.find(r => r.id === id)

    if (!row || busy) {
      return
    }

    busy = true

    try {
      const target = saveDefault
        ? `${pickerValue(row.model, row.provider.slug)} --global`
        : pickerValue(row.model, row.provider.slug)
      const r = await switchModel(host, target, confirmed)

      if (r.confirm_required) {
        confirm = { row, text: r.confirm_message || r.warning || `${row.model} is expensive. Switch anyway?` }
      } else {
        host.close(overlay)

        // The effort goes with the model when it changed.
        if (levelsFor(caps(row)).some(l => l.id === effort) && effort !== startEffort) {
          await host.setEffort(effort, saveDefault ? 'global' : 'session')
        }

        // After the switch: the gateway checks the tier against the session's new route.
        if (fastTouched && fastable(row)) {
          await setFast(host, fast ? 'fast' : 'normal')
        }
      }
    } catch (error) {
      host.transcript.notice(errorText(error), 'error')
      host.close(overlay)
    }

    busy = false
    host.changed()
  }

  const view = () => {
    const inScope = scope === ALL ? rows : rows.filter(r => `provider:${r.provider.slug}` === scope)
    const ranked = rank(inScope, query, r => `${modelSearchText(r.model)} ${r.providerName} ${r.provider.slug}`)
    const hits: Record<string, [number, number][]> = {}
    const order: (string | PickerGroup)[] = []

    // The current provider's group leads, then the backend's order.
    const groups = [...providers].sort(
      (a, b) => Number(Boolean(b.provider.is_current)) - Number(Boolean(a.provider.is_current))
    )

    for (const { provider, name } of groups) {
      const mine = ranked.filter(r => r.item.provider === provider)

      if (!mine.length) {
        continue
      }

      if (scope === ALL) {
        order.push({ count: mine.length, group: provider.slug, label: name })
      }

      for (const { item, positions } of mine) {
        order.push(item.id)

        if (positions.length) {
          hits[item.id] = hitRuns(positions, item.model.length)
        }
      }
    }

    shown = order.filter(o => typeof o === 'string')

    if (!selected || !shown.includes(selected)) {
      selected = shown[0]
    }

    return { hits, order }
  }

  const overlay: Overlay = {
    key: KEY,
    modal: true,
    node: () => {
      const { hits, order } = view()
      const priced = rows.some(r => r.provider.pricing?.[r.model])
      const columns: PickerColumn[] = priced ? [{ format: 'price', head: '$/M', id: 'price', priority: 2 }] : []

      const scopes: PickerScope[] = [
        { count: rows.length, icon: 'list', id: ALL, label: 'All models' },
        ...providers.map(({ provider, name }) => ({
          count: provider.models?.length ?? 0,
          ...optional('dot', provider.warning ? ('warning' as const) : undefined),
          group: 'Providers',
          id: `provider:${provider.slug}`,
          label: name,
          mark: { seed: provider.slug, text: name }
        }))
      ]

      const row = rows.find(r => r.id === selected)
      const levels = levelsFor(row && caps(row))

      return (
        <picker
          actions={[
            { id: 'global', keys: ['ctrl+s'], label: 'Save as default', on: saveDefault },
            ...(row && fastable(row) ? [{ id: 'fast', keys: ['ctrl+f'], label: '⚡ Fast', on: fast }] : []),
            { end: true, id: 'close', keys: ['esc'], label: 'Close' },
            { id: 'use', keys: ['enter'], label: saveDefault ? 'Switch and save' : 'Switch', primary: true }
          ]}
          columns={columns}
          key={KEY}
          {...optional(
            'confirm',
            confirm
              ? { act: 'confirm', label: saveDefault ? 'Switch and save anyway' : 'Switch anyway', text: confirm.text }
              : undefined
          )}
          current={current ? [current] : []}
          {...optional('empty', query ? undefined : 'No models in this scope')}
          hits={hits}
          icon="cpu"
          items={rows.map(itemOf)}
          layout="rows"
          {...optional('message', state === 'error' ? message : undefined)}
          noun="models"
          onAction={{
            cancel: () => {
              confirm = null
              host.changed()
            },
            clear: () => {
              query = ''
              host.changed()
            },
            close: () => host.close(overlay),
            confirm: () => void choose(confirm?.row.id, true),
            fast: () => {
              fast = !fast
              fastTouched = true
              host.changed()
            },
            global: () => {
              saveDefault = !saveDefault
              host.changed()
            },
            retry: () => void load(),
            scope: ev => {
              scope = typeof ev.value === 'string' ? ev.value : ALL
              host.changed()
            },
            strip: ev => {
              effort = levels.find(l => l.id === ev.value)?.id ?? effort
              host.changed()
            },
            use: () => void choose(selected)
          }}
          onActivate={ev => void choose(ev.item)}
          onSelect={ev => {
            selected = ev.item
            confirm = null
            host.changed()
          }}
          order={order}
          placeholder="Search models…"
          preview="side"
          query={query}
          scope={scope}
          scopes={scopes}
          {...optional('selected', selected)}
          size="lg"
          state={state}
          {...(levels.length
            ? {
                strip: {
                  items: levels.map(l => ({ id: l.id, label: l.label, on: l.id === effort })),
                  label: 'Effort  ⌃E',
                  selected: effort
                }
              }
            : {})}
          title="Models"
          total={rows.length}
        >
          {row ? preview(row, row.id === current) : null}
        </picker>
      )
    },
    onKey: (k: Key) => {
      if (confirm) {
        if (k.name === 'enter' || k.name === 'y') {
          void choose(confirm.row.id, true)
        } else if (k.name === 'escape' || k.name === 'n') {
          confirm = null
        }

        return true
      }

      if (k.name === 'escape') {
        host.close(overlay)

        return true
      }

      if (k.name === 'enter') {
        void choose(selected)

        return true
      }

      if (k.ctrl && k.name === 'e') {
        const row = rows.find(r => r.id === selected)
        const levels = levelsFor(row && caps(row))
        const at = levels.findIndex(l => l.id === effort)
        effort = levels[(at + (k.shift ? levels.length - 1 : 1)) % levels.length]?.id ?? effort

        return true
      }

      if (k.ctrl && k.name === 's') {
        saveDefault = !saveDefault

        return true
      }

      if (k.ctrl && k.name === 'f') {
        const row = rows.find(r => r.id === selected)

        if (row && fastable(row)) {
          fast = !fast
          fastTouched = true
        }

        return true
      }

      if (k.name === 'tab') {
        const ids = [ALL, ...providers.map(p => `provider:${p.provider.slug}`)]
        scope = ids[(ids.indexOf(scope) + (k.shift ? ids.length - 1 : 1)) % ids.length] ?? ALL

        return true
      }

      const moved = moveSelection(k, shown, selected)

      if (moved !== undefined) {
        selected = moved

        return true
      }

      const edited = editQuery(k, query)

      if (edited !== undefined) {
        query = edited
      }

      return true
    }
  }

  host.open(overlay)
  void load()
}

const caps = (row: Row) => row.provider.capabilities?.[row.model]

/** The model has a fast tier on its provider. */
const fastable = (row: Row) => Boolean(caps(row)?.fast || caps(row)?.ultrafast)

function itemOf(row: Row): PickerItem {
  const price = row.provider.pricing?.[row.model]
  const caps = row.provider.capabilities?.[row.model]
  const free = Boolean(price?.free)
  const unavailable = row.provider.unavailable_models?.includes(row.model)

  return {
    badges: [
      ...(free ? [{ text: 'free', tone: 'success' as const }] : []),
      ...(caps?.ultrafast
        ? [{ text: 'ultrafast', tone: 'info' as const }]
        : caps?.fast
          ? [{ text: 'fast', tone: 'info' as const }]
          : [])
    ],
    ...optional('disabled', unavailable ? `${row.providerName} doesn't offer ${row.model} on this plan` : undefined),
    ...optional(
      'facts',
      price && !free && price.input
        ? { price: `${price.input}·${price.output}` }
        : free
          ? { price: 'free' }
          : undefined
    ),
    id: row.id,
    label: row.model,
    mono: true,
    title: `${row.providerName} · ${row.model}`
  }
}

function preview(row: Row, isCurrent: boolean): JSX.Element[] {
  const caps = row.provider.capabilities?.[row.model]
  const price = row.provider.pricing?.[row.model]

  const facts: KvItem[] = [
    { k: [{ t: 'Provider' }], v: row.providerName },
    ...(price && (price.input || price.free)
      ? [
          {
            k: [{ t: 'Price' }],
            v: [{ s: 'mono', t: price.free ? 'free' : `${price.input} in · ${price.output} out` }]
          }
        ]
      : []),
    ...(caps
      ? [
          { k: [{ t: 'Reasoning' }], v: [{ s: 'mono', t: caps.reasoning ? 'yes' : 'no' }] },
          { k: [{ t: 'Fast mode' }], v: [{ s: 'mono', t: caps.fast || caps.ultrafast ? 'yes' : 'no' }] }
        ]
      : []),
    ...(row.provider.api_url ? [{ k: [{ t: 'Endpoint' }], v: [{ s: 'mono dim', t: row.provider.api_url }] }] : [])
  ]

  const short = row.model.split('/').at(-1) ?? row.model

  return [
    <text key="title" role="omp.picker.title" text={short} />,
    <text
      key="id"
      spans={[{ s: 'mono', t: `${row.provider.slug}/${row.model}` }]}
      title={row.model}
      truncate="middle"
    />,
    <row gap="xs" key="badges" wrap>
      {isCurrent ? <badge key="current" text="current" tone="success" /> : null}
      {caps?.reasoning ? <badge key="reasoning" text="reasoning" /> : null}
      {caps?.fast || caps?.ultrafast ? (
        <badge key="fast" text={caps.ultrafast ? 'ultrafast' : 'fast'} tone="info" />
      ) : null}
      {price?.free ? <badge key="free" text="free" tone="success" /> : null}
    </row>,
    <kv items={facts} key="facts" />,
    ...(row.provider.warning
      ? [<text key="warning" spans={[{ s: 'warning', t: row.provider.warning }]} wrap="word" />]
      : [])
  ]
}

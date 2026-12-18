// The model picker (`/model`, the composer's model chip): every configured
// provider's models in one `picker` sheet like omp's (search, a provider
// scope column, facts, a preview pane, the current model checked), switching
// the session's model with the gateway's `model` mutation as Ink's and Desktop's pickers do.
// Ctrl+S ("Save as default") also persists `model.provider` and `model.default` to config.yaml via
// `cli.exec` so new sessions start on the chosen model. The effort strip picks the reasoning effort
// to go with it (Ctrl+E steps it) and, for a model with a fast tier, Fast (Ctrl+F).

import type { ConfigSetResult, ModelOptionProvider, ModelOptionsResult } from '@hermes/shared/gateway-events'
import { modelSearchText } from '@hermes/shared/model-search-text'
import type { Key, PickerColumn, PickerGroup, PickerItem, PickerScope } from '@stencil-hq/tern'

import type { ChatPorts } from '../app/ports.js'
import { optional } from '../core/assert.js'
import { errorText } from '../core/errors.js'
import { mutateSession, parseModelArg } from '../hermes/mutate.js'
import { providerDisplayNames } from '../hermes/providers.js'
import { cachedModelOptions, fetchModelOptions } from '../modelCaps.js'
import { levelsFor } from '../session/effort.js'
import { setFast } from '../session/fast.js'
import { rpc } from '../wire/rpc.js'

import { isFastable as fastable, modelCaps as caps, modelItemOf as itemOf, modelPreview as preview, type ModelRow as Row } from './modelsView.js'
import type { Overlay } from './overlay.js'
import { editQuery, hitRuns, moveSelection, rank } from './search.js'

/** What the model picker reaches of the app. */
export type ModelsHost = Pick<ChatPorts, 'changed' | 'close' | 'gw' | 'open' | 'session' | 'setEffort' | 'transcript'>

const KEY = 'models'
const ALL = 'all'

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
export async function switchModel(
  host: ModelsHost,
  value: string,
  confirmed = false,
  onApplied?: () => void
): Promise<ConfigSetResult> {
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
    onApplied?.()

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
  } else {
    onApplied?.()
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
  let rowById = new Map<string, Row>()
  let items: PickerItem[] = []
  let columns: PickerColumn[] = []
  let scopes: PickerScope[] = []
  let providers: { provider: ModelOptionProvider; name: string }[] = []
  let sortedProviders: { provider: ModelOptionProvider; name: string }[] = []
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
  let closed = false
  const openSid = host.session.ref.live
  /** The ids shown, in order, for ↑/↓. */
  let shown: string[] = []
  let viewCache:
    | {
        rows: Row[]
        query: string
        scope: string
        hits: Record<string, [number, number][]>
        order: (string | PickerGroup)[]
        shown: string[]
      }
    | undefined

  const applyOptions = (r: ModelOptionsResult, preserveSelection: boolean) => {
    const list = r.providers ?? []
    const names = providerDisplayNames(list)
    providers = list.map((provider, i) => ({ name: names[i] ?? provider.name, provider }))
    sortedProviders = [...providers].sort(
      (a, b) => Number(Boolean(b.provider.is_current)) - Number(Boolean(a.provider.is_current))
    )
    rows = providers.flatMap(({ provider, name }) =>
      (provider.models ?? []).map(model => {
        const id = `${provider.slug}\t${model}`
        const row: Row = {
          id,
          item: itemOf(provider, name, model, id),
          model,
          provider,
          providerName: name,
          searchText: `${modelSearchText(model)} ${name} ${provider.slug}`
        }

        return row
      })
    )
    rowById = new Map(rows.map(row => [row.id, row]))
    items = rows.map(row => row.item)
    const priced = rows.some(row => row.provider.pricing?.[row.model])
    columns = priced ? [{ format: 'price', head: '$/M', id: 'price', priority: 2 }] : []
    scopes = [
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
    const currentProvider = list.find(p => p.is_current)?.slug ?? r.provider ?? ''
    current =
      rows.find(row => row.model === r.model && row.provider.slug === currentProvider)?.id ??
      rows.find(row => row.model === r.model)?.id ??
      ''

    if (!preserveSelection || !selected || !rowById.has(selected)) {
      selected = current || rows[0]?.id
    }

    viewCache = undefined
    state = 'ready'
  }

  const load = async (background = false) => {
    if (!background) {
      state = 'loading'
      host.changed()
    }

    try {
      const r = await fetchModelOptions(host.gw, openSid)

      if (closed) {
        return
      }

      applyOptions(r, background)
    } catch (error) {
      if (closed) {
        return
      }

      if (!background || state !== 'ready') {
        state = 'error'
        message = errorText(error)
      }
    }

    host.changed()
  }

  const choose = async (id: string | undefined, confirmed = false) => {
    const row = id ? rowById.get(id) : undefined

    if (!row || busy) {
      return
    }

    busy = true

    try {
      const target = saveDefault
        ? `${pickerValue(row.model, row.provider.slug)} --global`
        : pickerValue(row.model, row.provider.slug)
      const r = await switchModel(host, target, confirmed, () => host.close(overlay))

      if (r.confirm_required) {
        confirm = { row, text: r.confirm_message || r.warning || `${row.model} is expensive. Switch anyway?` }
      } else {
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
    if (!viewCache || viewCache.rows !== rows || viewCache.query !== query || viewCache.scope !== scope) {
      const inScope = scope === ALL ? rows : rows.filter(r => `provider:${r.provider.slug}` === scope)
      const ranked = rank(inScope, query, r => r.searchText)
      const byProvider = new Map<ModelOptionProvider, typeof ranked>()

      for (const entry of ranked) {
        const list = byProvider.get(entry.item.provider)

        if (list) {
          list.push(entry)
        } else {
          byProvider.set(entry.item.provider, [entry])
        }
      }

      const hits: Record<string, [number, number][]> = {}
      const order: (string | PickerGroup)[] = []
      const nextShown: string[] = []

      for (const { provider, name } of sortedProviders) {
        const mine = byProvider.get(provider)

        if (!mine?.length) {
          continue
        }

        if (scope === ALL) {
          order.push({ count: mine.length, group: provider.slug, label: name })
        }

        for (const { item, positions } of mine) {
          order.push(item.id)
          nextShown.push(item.id)

          if (positions.length) {
            hits[item.id] = hitRuns(positions, item.model.length)
          }
        }
      }

      viewCache = { hits, order, query, rows, scope, shown: nextShown }
    }

    shown = viewCache.shown

    if (!selected || !shown.includes(selected)) {
      selected = shown[0]
    }

    return { hits: viewCache.hits, order: viewCache.order }
  }

  const overlay: Overlay = {
    key: KEY,
    modal: true,
    node: () => {
      const { hits, order } = view()
      const row = selected ? rowById.get(selected) : undefined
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
          items={items}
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
    onClose: () => {
      closed = true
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
        const row = selected ? rowById.get(selected) : undefined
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
        const row = selected ? rowById.get(selected) : undefined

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

  const cached = cachedModelOptions(host.gw, openSid)

  if (cached) {
    applyOptions(cached, false)
  }

  host.open(overlay)
  void load(Boolean(cached))
}

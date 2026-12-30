// The model picker (`/model`, the composer's model chip): every configured
// provider's models in one `picker` sheet like omp's (search, a provider
// scope column, facts, a preview pane, the current model checked), switching
// the session's model with the gateway's `model` mutation as Ink's and Desktop's pickers do.
// Ctrl+S ("Save as default") also persists `model.provider` and `model.default` to config.yaml via
// `cli.exec` so new sessions start on the chosen model. The effort strip picks the reasoning effort
// to go with it (Ctrl+E steps it) and, for a model with a fast tier, Fast (Ctrl+F).

import type { ModelOptionProvider, ModelOptionsResult } from '@hermes/shared/gateway-events'
import { modelSearchText } from '@hermes/shared/model-search-text'
import type { Key, PickerColumn, PickerGroup, PickerItem, PickerScope } from '@stencil-hq/tern'

import type { ChatPorts } from '../app/ports.js'
import { optional } from '../core/assert.js'
import { errorText } from '../core/errors.js'
import { mutateSession, type ParsedModelArg } from '../hermes/mutate.js'
import { providerDisplayNames } from '../hermes/providers.js'
import { cachedModelOptions, fetchModelOptions } from '../modelCaps.js'
import { levelsFor } from '../session/effort.js'
import { setFast } from '../session/fast.js'
import type { PendingModel } from '../session/state.js'
import { rpc } from '../wire/rpc.js'
import { modelOutcome, type ModelOutcome } from '../wire/schemas.js'

import { isFastable as fastable, modelCaps as caps, modelItemOf as itemOf, modelPreview as preview, type ModelRow as Row } from './modelsView.js'
import type { Overlay } from './overlay.js'
import { confirmOverlay } from './prompts.js'
import { editQuery, hitRuns, moveSelection, rank } from './search.js'

/** What the model picker reaches of the app. */
export type ModelsHost = Pick<ChatPorts, 'changed' | 'close' | 'gw' | 'open' | 'session' | 'setEffort' | 'transcript'>

const KEY = 'models'
const ALL = 'all'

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

    if (!r || r.code !== 0) {
      throw new Error(r?.output?.trim() || `\`hermes ${argv.join(' ')}\` failed (exit ${r?.code ?? 'unknown'}).`)
    }
  }
}

interface ModelTarget extends ParsedModelArg {
  effort?: string | undefined
  fast?: 'fast' | 'normal' | undefined
  confirm?: string
}

const saves = new WeakMap<ModelsHost['gw'], Promise<void>>()

function saveDefault(host: ModelsHost, model: string, provider: string) {
  const { gw, session } = host
  const sid = session.ref.live
  const report = (text: string, tone: 'info' | 'error') => {
    if (session.ref.live === sid) {
      host.transcript.notice(text, tone)
      host.changed()
    }
  }

  // Keep each pair of config writes together without holding up the next switch or prompt.
  const saved = (saves.get(gw) ?? Promise.resolve())
    .then(() => saveDefaultModel(gw, model, provider))
    .then(
      () => report(`Saved ${model} as default.`, 'info'),
      error => report(`Could not save default model: ${errorText(error)}`, 'error')
    )
  saves.set(gw, saved)
}

async function requestModel(host: ModelsHost, target: ModelTarget, pick: PendingModel) {
  const { session } = host
  const sid = session.ref.live

  if (!sid) {
    throw new Error('Wait for the session to start before switching models.')
  }

  const { promise, resolve } = Promise.withResolvers<ModelOutcome | null>()
  pick.deferred = resolve
  const result = await mutateSession(host.gw, sid, 'model', { ...target.payload, ...optional('confirm', target.confirm) })
  const receipt = modelOutcome.parse(result)

  if (receipt.status !== 'deferred') {
    return receipt
  }

  if (session.pendingModel !== pick) {
    return null
  }

  // The owner applies this durable pick before claiming the next queued turn.
  pick.admission?.resolve(true)
  delete pick.admission
  host.transcript.notice(`Requested ${pick.model} for the next turn.`)
  host.changed()

  const outcome = await promise

  if (outcome?.model && outcome.status !== 'refused' && receipt.model !== outcome.model) {
    throw new Error(`The session changed to ${outcome.model} instead.`)
  }

  return outcome
}

function askToSwitch(host: ModelsHost, target: ModelTarget, outcome: ModelOutcome) {
  const { confirm, confirm_message: message } = outcome
  const sid = host.session.ref.live

  if (!confirm || target.confirm) {
    throw new Error(message || 'The model switch needs confirming again; try once more.')
  }

  host.open(confirmOverlay(host, {
    confirm: target.global ? 'Switch and save anyway' : 'Switch anyway',
    detail: message || `Switch to ${target.payload.model}?`,
    onConfirm: () => {
      if (host.session.ref.live === sid) {
        void switchModel(host, { ...target, confirm })
      }
    },
    title: 'Confirm model switch'
  }))
}

async function applyModel(host: ModelsHost, target: ModelTarget, pick: PendingModel) {
  const { session, transcript } = host
  const ref = session.ref
  const current = () => session.pendingModel === pick
  const outcome = await requestModel(host, target, pick)

  if (!outcome || session.ref !== ref) {
    return false
  }

  if (outcome.status === 'confirmation_required' || outcome.confirm_required) {
    if (current()) {
      askToSwitch(host, target, outcome)
    }

    return false
  }

  const { model } = outcome

  if (!model || outcome.status === 'refused' || outcome.status === 'failed') {
    throw new Error(outcome.detail || outcome.reason || 'The gateway did not confirm the model switch.')
  }

  const provider = outcome.provider || target.payload.provider
  session.info = { ...session.info, model, ...optional('provider', provider) }

  if (!current()) {
    return false
  }

  transcript.notice(`Switched to ${model}.`)
  host.changed()

  if (target.effort) {
    await host.setEffort(target.effort, target.global ? 'global' : 'session')
  }

  if (target.fast && current()) {
    await setFast(host, target.fast)
  }

  if (target.global && current()) {
    saveDefault(host, model, provider ?? '')
  }

  return current()
}

export async function switchModel(host: ModelsHost, target: ModelTarget) {
  const { session } = host
  const previous = session.pendingModel
  const { promise, resolve } = Promise.withResolvers<void>()
  const pick: PendingModel = { admission: Promise.withResolvers<boolean>(), done: promise, model: target.payload.model }
  session.pendingModel = pick
  previous?.admission?.resolve(false)
  previous?.deferred?.(null)
  host.changed()

  try {
    // A second choice must take the first write's new revision, not race its retry.
    await previous?.done
    const applied = session.pendingModel === pick && (await applyModel(host, target, pick))
    pick.admission?.resolve(applied)
  } catch (error) {
    if (session.pendingModel === pick) {
      host.transcript.notice(`Could not switch to ${pick.model}: ${errorText(error)}`, 'error')
    }

    pick.admission?.resolve(false)
  } finally {
    resolve()

    if (session.pendingModel === pick) {
      delete session.pendingModel
      host.changed()
    }
  }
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

  const choose = (id: string | undefined) => {
    const row = id ? rowById.get(id) : undefined

    if (!row || closed || host.session.ref.live !== openSid) {
      return
    }

    host.close(overlay)
    void switchModel(host, {
      global: saveDefault,
      payload: { model: row.model, provider: row.provider.slug },
      effort: effort !== startEffort && levelsFor(caps(row)).some(l => l.id === effort) ? effort : undefined,
      fast: fastTouched && fastable(row) ? (fast ? 'fast' : 'normal') : undefined
    })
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
          current={current ? [current] : []}
          {...optional('empty', query ? undefined : 'No models in this scope')}
          hits={hits}
          icon="cpu"
          items={items}
          layout="rows"
          {...optional('message', state === 'error' ? message : undefined)}
          noun="models"
          onAction={{
            clear: () => {
              query = ''
              host.changed()
            },
            close: () => host.close(overlay),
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
    const info = host.session.info
    const active = info?.model && cached.model && info.model !== cached.model
      ? { model: info.model, provider: info.provider ?? '', providers: (cached.providers ?? []).map(p => ({ ...p, is_current: p.slug === info.provider })) }
      : cached
    applyOptions(active, false)
  }

  host.open(overlay)
  void load(Boolean(cached))
}

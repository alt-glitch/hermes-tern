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
import { rpc } from '../wire/rpc.js'
import { type ModelAnswer, modelAnswer } from '../wire/schemas.js'

import { isFastable as fastable, modelCaps as caps, modelItemOf as itemOf, modelPreview as preview, type ModelRow as Row } from './modelsView.js'
import type { Overlay } from './overlay.js'
import { confirmOverlay } from './prompts.js'
import { editQuery, hitRuns, moveSelection, rank } from './search.js'

/** What the model picker reaches of the app. */
export type ModelsHost = Pick<ChatPorts, 'changed' | 'close' | 'gw' | 'open' | 'overlays' | 'releasePrompts' | 'session' | 'setEffort' | 'transcript'>

const KEY = 'models'
const ALL = 'all'

const CONFIRM_TITLE = 'Confirm model switch'

/** What a pick asks for: the model, and what was chosen beside it. */
export interface ModelTarget extends ParsedModelArg {
  effort?: string | undefined
  fast?: 'fast' | 'normal' | undefined
  /** The gateway's token for a guarded model the user said yes to. */
  confirm?: string | undefined
}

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

/** "Save as default": the effort picked with the model, then the model. Nothing waits for it. */
async function saveDefaults(host: ModelsHost, effort: string | undefined, model: string, provider: string) {
  const sid = host.session.ref.live

  if (effort) {
    await host.setEffort(effort, 'global')
  }

  const failed = await saveDefaultModel(host.gw, model, provider).then(() => '', errorText)

  if (sid === host.session.ref.live) {
    host.transcript.notice(failed ? `Could not save default model: ${failed}` : `Saved ${model} as default.`, failed ? 'error' : 'info')
    host.changed()
  }
}

function sayRefused(host: ModelsHost, model: string, { confirm_message, detail, reason }: ModelAnswer) {
  host.transcript.notice(`Could not switch to ${model}: ${detail || confirm_message || reason || 'the gateway did not confirm it'}`, 'error')
}

/** Asks about a guarded model; a yes picks it again with the gateway's token. */
function askToSwitch(host: ModelsHost, target: ModelTarget, { confirm, confirm_message: message }: ModelAnswer) {
  const sid = host.session.ref.live

  host.open(
    confirmOverlay(host, {
      confirm: target.global ? 'Switch and save anyway' : 'Switch anyway',
      detail: message || `Switch to ${target.payload.model}?`,
      onConfirm: () => {
        if (sid === host.session.ref.live) {
          void switchModel(host, { ...target, confirm })
        }
      },
      title: CONFIRM_TITLE
    })
  )
}

/**
 * Switches the shown session's model. Its name shows at once, and prompts wait until the gateway
 * answers. During a turn it answers `deferred`: it keeps the pick for the next turn, so the pick is
 * over here too; session.info names the model once it runs, and modelUpdated hears if it does not.
 */
export async function switchModel(host: ModelsHost, target: ModelTarget) {
  const { gw, session, transcript } = host
  const { confirm, effort, fast, global, payload } = target
  const sid = session.ref.live ?? ''
  const before = session.pendingModel?.answer

  const ask = async (): Promise<ModelAnswer> => {
    // The gateway fences each write by the revision the last one made.
    await before

    try {
      return modelAnswer.parse(await mutateSession(gw, sid, 'model', { ...payload, ...optional('reasoning', effort), ...optional('confirm', confirm) }))
    } catch (error) {
      return { detail: errorText(error) }
    }
  }

  const pick = { answer: ask(), name: payload.model }
  session.pendingModel = pick
  host.changed()
  const r = await pick.answer

  // A newer pick replaced it, or the view moved to another chat.
  if (session.pendingModel !== pick) {
    return
  }

  delete session.pendingModel

  if (r.model) {
    const provider = r.provider || payload.provider

    if (r.status === 'deferred') {
      transcript.notice(`Model switches to ${r.model} from the next turn.`)
    } else {
      session.info = { ...session.info, model: r.model, ...optional('provider', provider) }
      transcript.notice(`Switched to ${r.model}.`)
    }

    if (fast) {
      void setFast(host, fast)
    }

    if (global) {
      void saveDefaults(host, effort, r.model, provider ?? '')
    }
  } else if (r.confirm && !confirm) {
    askToSwitch(host, target, r)
  } else {
    sayRefused(host, payload.model, r)
  }

  host.releasePrompts(Boolean(r.model))
  host.changed()
}

/**
 * The gateway settled a model pick (`session.updated`), this window's or another's. Every window
 * hears of a refusal and of a question about a guarded model, and an open question closes.
 */
export function modelUpdated(host: ModelsHost, r: ModelAnswer) {
  const asked = host.overlays.find(o => o.key === `confirm:${CONFIRM_TITLE}`)

  if (asked) {
    host.close(asked)
  }

  if (r.status === 'refused') {
    sayRefused(host, r.target_model ?? '', r)
  } else if (r.confirm && r.payload) {
    const { model, provider, reasoning } = r.payload
    askToSwitch(host, { effort: reasoning, global: false, payload: { model, ...optional('provider', provider) } }, r)
  }

  host.changed()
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

    if (!row) {
      return
    }

    host.close(overlay)
    void switchModel(host, {
      // The effort goes with the model when it changed.
      effort: effort !== startEffort && levelsFor(caps(row)).some(l => l.id === effort) ? effort : undefined,
      fast: fastTouched && fastable(row) ? (fast ? 'fast' : 'normal') : undefined,
      global: saveDefault,
      payload: { model: row.model, provider: row.provider.slug }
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
            use: () => choose(selected)
          }}
          onActivate={ev => choose(ev.item)}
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
        choose(selected)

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

  const cached = cachedModelOptions(host.gw)

  if (cached) {
    // The rows may come from another session or from before a switch: the current one is this session's.
    const { model, provider } = host.session.info ?? {}
    applyOptions({ model: model ?? '', provider: provider ?? '', providers: (cached.providers ?? []).map(p => ({ ...p, is_current: p.slug === provider })) }, false)
  }

  host.open(overlay)
  void load(Boolean(cached))
}

// Switching the shown session's model, from the picker, `/model` or a yes to a guarded one: a
// `model` mutation as Ink's and Desktop's pickers send it, with the effort picked beside it. While a
// turn runs the gateway keeps the pick for the turn's end and says on `session.updated` what came of
// it. The dock shows the name from the first moment (SessionState.pendingModel), and prompts wait
// behind the pick in the queue (holdsPrompts).

import type { ChatPorts } from '../app/ports.js'
import { optional } from '../core/assert.js'
import { errorText } from '../core/errors.js'
import { mutateSession } from '../hermes/mutate.js'
import { withEffort } from '../session/effort.js'
import { setFast } from '../session/fast.js'
import type { ModelTarget, PendingModel } from '../session/state.js'
import { rpc } from '../wire/rpc.js'
import { modelOutcome, type ModelOutcome } from '../wire/schemas.js'

import { confirmOverlay } from './prompts.js'

/** What a model switch, and the picker that starts one, reach of the app. */
export type ModelsHost = Pick<ChatPorts, 'changed' | 'close' | 'gw' | 'open' | 'overlays' | 'releasePrompts' | 'session' | 'setEffort' | 'transcript'>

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

const CONFIRM_TITLE = 'Confirm model switch'

type Verdict = 'applied' | 'asks' | 'refused'

/** What came of a pick: the session runs on the model, the gateway wants a yes first, or neither. */
function verdictOf({ confirm_required, model, status }: ModelOutcome): Verdict {
  if (status === 'confirmation_required' || confirm_required) {
    return 'asks'
  }

  return model && status !== 'refused' && status !== 'failed' ? 'applied' : 'refused'
}

/** Asks the user about a guarded model; a yes picks it again with the gateway's token. */
function askToSwitch(host: ModelsHost, target: ModelTarget, { confirm, confirm_message: message, target_model: model }: ModelOutcome) {
  const sid = host.session.ref.live

  host.open(confirmOverlay(host, {
    confirm: target.global ? 'Switch and save anyway' : 'Switch anyway',
    detail: message || `Switch to ${model || target.payload.model}?`,
    onConfirm: () => {
      if (host.session.ref.live === sid) {
        void switchModel(host, { ...target, confirm })
      }
    },
    title: CONFIRM_TITLE
  }))
}

/** `pick` is over: the pending name goes, and so do the prompts behind it (back to the composer unless it `applied`). */
function endPick(host: ModelsHost, pick: PendingModel, applied: boolean) {
  if (host.session.pendingModel === pick) {
    delete host.session.pendingModel
    host.releasePrompts(applied)
    host.changed()
  }
}

function failPick(host: ModelsHost, pick: PendingModel, why: string) {
  if (host.session.pendingModel === pick) {
    host.transcript.notice(`Could not switch to ${pick.target.payload.model}: ${why}`, 'error')
    endPick(host, pick, false)
  }
}

/** Shows what the gateway committed for `target` before its session.info says so. */
function showModel({ session }: ModelsHost, target: ModelTarget, outcome: ModelOutcome) {
  const info = { ...session.info, ...optional('model', outcome.model), ...optional('provider', outcome.provider || target.payload.provider) }
  const effort = outcome.effort ?? target.effort
  session.info = effort && effort !== info.reasoning_effort ? withEffort(info, effort, undefined) : info
}

/** What the gateway does not take with the model: the default effort, Fast and the default model, in that order. */
async function finishPick(host: ModelsHost, pick: PendingModel, model: string, provider: string) {
  const { effort, fast, global } = pick.target
  const current = () => host.session.pendingModel === pick

  if (effort && global) {
    await host.setEffort(effort, 'global')
  }

  if (fast && current()) {
    await setFast(host, fast)
  }

  if (global && current()) {
    saveDefault(host, model, provider)
  }

  endPick(host, pick, true)
}

/** The gateway's answer for `pick`, now or at the turn's end; throws when it did not apply. `ref`: the session it was for. */
async function landPick(host: ModelsHost, pick: PendingModel, outcome: ModelOutcome, ref = host.session.ref) {
  const { session, transcript } = host
  const { target } = pick
  const current = session.pendingModel === pick
  const { model = '' } = outcome

  switch (verdictOf(outcome)) {
    case 'refused':
      throw new Error(outcome.detail || outcome.reason || 'The gateway did not confirm the model switch.')

    case 'asks':
      if (!outcome.confirm || target.confirm) {
        throw new Error(outcome.confirm_message || 'The model switch needs confirming again; try once more.')
      }

      if (current) {
        endPick(host, pick, false)
        askToSwitch(host, target, outcome)
      }

      return

    case 'applied':
      // One that a newer pick replaced still changed the session.
      if (current || session.ref === ref) {
        showModel(host, target, outcome)
      }

      if (!current) {
        return
      }

      transcript.notice(`Switched to ${model}.`)

      if (outcome.warning) {
        transcript.notice(outcome.warning, 'warning')
      }

      host.changed()
      await finishPick(host, pick, model, outcome.provider || target.payload.provider || '')
  }
}

/** Whether `outcome` is of the pick `receipt` put on record for `asked`, not of one before it. */
function settles(outcome: ModelOutcome, receipt: ModelOutcome, asked: string): boolean {
  // Only a commit carries a revision; a refusal and a question name the pick they are about.
  return outcome.revision === undefined ? (outcome.payload?.model ?? outcome.target_model) === asked : outcome.revision > (receipt.revision ?? Infinity)
}

/** Switches the shown session's model. The new name shows at once; prompts wait as holdsPrompts says. */
export async function switchModel(host: ModelsHost, target: ModelTarget) {
  const { session } = host
  const { pendingModel: previous, ref } = session
  const { promise: done, resolve } = Promise.withResolvers<void>()
  const pick: PendingModel = { done, target }
  session.pendingModel = pick
  host.changed()

  try {
    // A second choice must take the first write's new revision, not race its retry.
    await previous?.done

    if (session.pendingModel !== pick) {
      return
    }

    if (!ref.live) {
      throw new Error('Wait for the session to start before switching models.')
    }

    const { confirm, effort, payload } = target
    const answer = await mutateSession(host.gw, ref.live, 'model', { ...payload, ...optional('reasoning', effort), ...optional('confirm', confirm) })
    const outcome = modelOutcome.parse(answer)

    if (outcome.status !== 'deferred') {
      await landPick(host, pick, outcome, ref)
    } else if (session.pendingModel === pick) {
      // The gateway applies it before it claims the next queued turn.
      pick.deferred = outcome.model ?? payload.model
      host.transcript.notice(`Requested ${payload.model} for the next turn.`)
      host.releasePrompts(true)
      host.changed()

      if (pick.overtook && settles(pick.overtook, outcome, payload.model)) {
        modelUpdated(host, pick.overtook)
      }
    }
  } catch (error) {
    failPick(host, pick, errorText(error))
  } finally {
    resolve()
  }
}

/** A model's name without its vendor, case and punctuation: `anthropic/claude-opus-5.5` and `claude-opus-5-5` are one. */
const bareName = (model: string) => model.trim().toLowerCase().split('/').at(-1)?.replace(/[^a-z0-9]/g, '') ?? ''

/**
 * Whether `model` is what the user asked for as `asked`. The gateway answers with the full name of
 * a short one, and says nothing of a pick another window put in its place.
 */
async function isAskedModel(gw: ModelsHost['gw'], asked: string, model: string): Promise<boolean> {
  const name = bareName(model)

  // Hermes' own aliases are a single word of the full name (`sonnet`, `gpt5`).
  if (bareName(asked) === name || (/^[a-z]+\d?$/i.test(asked) && name.includes(asked.toLowerCase()))) {
    return true
  }

  const aliases = [`model_aliases.${asked}.model`, `model.aliases.${asked}.model`, `model.aliases.${asked}`].map(async key => {
    const r = await rpc(gw, 'cli.exec', { argv: ['config', 'get', key] })

    return r?.code === 0 && bareName(r.output ?? '') === name
  })

  return (await Promise.all(aliases.map(a => a.catch(() => false)))).includes(true)
}

/** Asks about the guarded model a pick made during a turn named: this pane's `pick`, else another window's. */
function askAfterTurn(host: ModelsHost, pick: PendingModel | undefined, outcome: ModelOutcome) {
  const { payload = { model: outcome.target_model ?? '' } } = outcome

  if (pick) {
    endPick(host, pick, false)
  }

  if (outcome.confirm && payload.model) {
    // This pane's own pick keeps the Fast and the default chosen with it.
    const own = pick?.target.payload.model === payload.model ? pick.target : undefined
    askToSwitch(host, own ?? { effort: payload.reasoning, global: false, payload: { model: payload.model, ...optional('provider', payload.provider) } }, outcome)
  }
}

/** The gateway settled `pick`, which it kept for the turn's end. */
async function landKept(host: ModelsHost, pick: PendingModel, outcome: ModelOutcome) {
  const { deferred } = pick
  const { model } = outcome
  pick.deferred = undefined

  try {
    if (model && model !== deferred && verdictOf(outcome) === 'applied' && !(await isAskedModel(host.gw, pick.target.payload.model, model))) {
      throw new Error(`The session changed to ${model} instead.`)
    }

    await landPick(host, pick, outcome)
  } catch (error) {
    failPick(host, pick, errorText(error))
  }
}

/**
 * The gateway settled a pick made during a turn (`session.updated`): this pane's own, or another
 * window's. A question about a guarded model goes to every window, and to one that attaches later.
 */
export function modelUpdated(host: ModelsHost, outcome: ModelOutcome) {
  const { session, transcript } = host
  const pick = session.pendingModel

  // This pane's own pick is on its way: its answer says whether this was of it.
  if (pick && !pick.deferred) {
    pick.overtook = outcome

    return
  }

  const verdict = verdictOf(outcome)
  const question = host.overlays.find(o => o.key === `confirm:${CONFIRM_TITLE}`)

  // Another window answered it, or the gateway asks again with a new token.
  if (question) {
    host.close(question)
  }

  if (verdict !== 'applied') {
    // Queued messages can start on the committed route before the user can answer a guard.
    transcript.notice(`Model not switched. Queued messages use ${outcome.committed_model || outcome.model || session.info?.model || 'the current model'}.`, 'warning')
    host.changed()
  }

  if (verdict === 'asks') {
    askAfterTurn(host, pick, outcome)
  } else if (pick) {
    void landKept(host, pick, outcome)
  }
}

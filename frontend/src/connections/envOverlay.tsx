// Credential collection sheet for an MCP `manage_connections` row whose `required_env` asks for
// secrets or editable fields. Reuses the same masked-input primitives as `prompts/masked.tsx`.

import { Composer } from '../draft/composer.js'
import type { Overlay, OverlayHost } from '../overlays/overlay.js'
import { isCtrlC } from '../prompts/ask.js'
import { maskedOffset, maskOf, unmaskEdit } from '../prompts/mask.js'
import { actionsRow } from '../view/ui/button.js'

import type { ConnectTarget, EnvField } from './cards.js'

interface RowState {
  field: EnvField
  value: Composer
}

export function connectEnvOverlay(
  host: OverlayHost,
  target: ConnectTarget,
  onSubmit: (env: Record<string, string>) => void
): Overlay {
  const key = `connect-env:${target.name}`
  const rows: RowState[] = (target.envFields ?? []).map(field => {
    const composer = new Composer()

    if (!field.secret && field.default) {
      composer.set(field.default)
    }

    return { field, value: composer }
  })

  let at = 0
  let error = ''

  const submit = () => {
    const missing = rows.find(r => r.field.required && !r.value.text.trim())

    if (missing) {
      error = `${missing.field.prompt} is required.`
      host.changed()

      return
    }

    const env: Record<string, string> = {}

    for (const r of rows) {
      const text = r.value.text

      if (text) {
        env[r.field.name] = text
      }
    }

    host.close(overlay)
    onSubmit(env)
  }

  const cancel = () => host.close(overlay)

  const title = target.update ? `Update ${target.title}` : `Set up ${target.title}`
  const launchLine = target.launch
    ? `${target.launch.kind === 'stdio' ? 'Runs' : 'Connects to'}: ${target.launch.target}`
    : ''

  const overlay: Overlay = {
    cancel,
    focus: id => `${id}.body.c${at}.f${at}`,
    key,
    modal: true,
    node: () => (
      <overlay anchor="bottom" key={key} modal role="omp.overlay.ask" size="md">
        <col gap="md" key="body">
          <md key="question" role="omp.ask.question" text={title} />
          {launchLine ? <text key="launch" spans={[{ s: 'mono muted', t: launchLine }]} wrap="word" /> : null}
          {target.detail && target.state === 'failed' ? (
            <text key="detail" spans={[{ s: 'error', t: target.detail }]} wrap="word" />
          ) : null}
          {rows.map((r, i) => (
            <col gap="xs" key={`c${i}`}>
              <text
                key={`l${i}`}
                spans={[{ s: 'muted', t: `${r.field.prompt}${r.field.required ? ' *' : ''}` }]}
                wrap="none"
              />
              <input
                cursor={r.field.secret ? maskedOffset(r.value.text, r.value.cursor) : r.value.cursor}
                key={`f${i}`}
                onEdit={ev => {
                  at = i
                  error = ''
                  const edit = r.field.secret ? unmaskEdit(r.value.text, ev) : ev

                  if (edit) {
                    r.value.edit(edit)
                  }

                  host.changed()
                }}
                onFocus={() => {
                  at = i
                  host.changed()
                }}
                placeholder={r.field.secret ? 'Hidden while you type' : r.field.name}
                role="omp.ask.input"
                text={r.field.secret ? maskOf(r.value.text) : r.value.text}
              />
            </col>
          ))}
          {error ? <text key="error" spans={[{ s: 'error', t: error }]} wrap="word" /> : null}
          {actionsRow([
            { hint: 'escape', key: 'cancel', keys: ['escape'], label: 'Cancel', onClick: cancel },
            {
              hint: 'enter',
              key: 'ok',
              keys: ['enter'],
              kind: 'primary',
              label: target.update ? 'Update' : 'Connect',
              onClick: submit
            }
          ])}
        </col>
      </overlay>
    ),
    onKey: k => {
      if (k.name === 'escape' || isCtrlC(k)) {
        cancel()
      } else if (k.name === 'tab' && rows.length > 1) {
        at = (at + 1) % rows.length
      } else if (k.name === 'enter' && at < rows.length - 1) {
        at += 1
      } else if (k.name === 'enter') {
        submit()
      } else if (k.name !== 'up' && k.name !== 'down') {
        error = ''
        rows[at]?.value.key(k)
      }

      return true
    }
  }

  return overlay
}

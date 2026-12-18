// Pure view helpers for the model picker: building each row's PickerItem once and rendering the
// selected model's side preview panel.

import type { ModelOptionProvider } from '@hermes/shared/gateway-events'
import type { JSX, KvItem, PickerItem } from '@stencil-hq/tern'

import { optional } from '../core/assert.js'

export interface ModelRow {
  id: string
  provider: ModelOptionProvider
  providerName: string
  model: string
  searchText: string
  item: PickerItem
}

export const modelCaps = (row: ModelRow) => row.provider.capabilities?.[row.model]

/** The model has a fast tier on its provider. */
export const isFastable = (row: ModelRow) => Boolean(modelCaps(row)?.fast || modelCaps(row)?.ultrafast)

export function modelItemOf(
  provider: ModelOptionProvider,
  providerName: string,
  model: string,
  id: string
): PickerItem {
  const price = provider.pricing?.[model]
  const caps = provider.capabilities?.[model]
  const free = Boolean(price?.free)
  const unavailable = provider.unavailable_models?.includes(model)

  return {
    badges: [
      ...(free ? [{ text: 'free', tone: 'success' as const }] : []),
      ...(caps?.ultrafast
        ? [{ text: 'ultrafast', tone: 'info' as const }]
        : caps?.fast
          ? [{ text: 'fast', tone: 'info' as const }]
          : [])
    ],
    ...optional('disabled', unavailable ? `${providerName} doesn't offer ${model} on this plan` : undefined),
    ...optional(
      'facts',
      price && !free && price.input
        ? { price: `${price.input}·${price.output}` }
        : free
          ? { price: 'free' }
          : undefined
    ),
    id,
    label: model,
    mono: true,
    title: `${providerName} · ${model}`
  }
}

export function modelPreview(row: ModelRow, isCurrent: boolean): JSX.Element[] {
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

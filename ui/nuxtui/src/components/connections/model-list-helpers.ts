import type { ModelInfoDTO } from '@/contracts/wire.generated';
import { startingContextSize } from '@/shared/number-picks';
import { setConnectionScrollCacheValue } from '@/stores';
import type { ConnectionDraftValue } from '@/stores';

// What the model picker says about a listed model. Only what the provider's
// own list reports is shown: a price it leaves out is never guessed.

export type ModelSort = 'name' | 'price';

/** Dollars per million tokens, e.g. $3.00, $0.075; tiny prices keep their size. */
export function formatPrice(value: number): string {
  if (value < 0.0001) return 'under $0.0001';
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

type Prices = Pick<
  ModelInfoDTO,
  'input_cost_per_million' | 'output_cost_per_million' | 'cached_input_cost_per_million'
>;

/** Input, output and cached-input price in one line; empty when none is listed. */
export function priceText(model: Prices): string {
  const parts = [
    [model.input_cost_per_million, 'in'],
    [model.output_cost_per_million, 'out'],
    [model.cached_input_cost_per_million, 'cached'],
  ] as const;
  const known = parts.flatMap(([price, name]) => (price ? [`${formatPrice(price)} ${name}`] : []));
  return known.length > 0 ? `${known.join(', ')} per million tokens` : '';
}

/** Price of a listed model. A zero counts as free only where the id says so. */
export function modelPriceText(model: ModelInfoDTO): string {
  return priceText(model) || (model.id.endsWith(':free') ? 'Free' : '');
}

export function subscriptionText(model: ModelInfoDTO): string {
  if (model.subscription_included === undefined) return '';
  if (!model.subscription_included) return 'Not in the subscription';
  const times = model.subscription_input_multiplier ?? 1;
  return times > 1 ? `In the subscription, input counts ${times}x` : 'In the subscription';
}

/** What helps to choose: size, what it can read, and the day it goes away. */
export function modelFactsText(model: ModelInfoDTO): string {
  return [
    model.context_window
      ? `Context ${model.context_window.toLocaleString('en-US')}`
      : 'Context size not known',
    model.supports_vision ? 'sees pictures' : '',
    model.takes_pdf ? 'reads PDF files' : '',
    model.reference_images ? `takes up to ${model.reference_images} reference pictures` : '',
    model.reference_images === 0 ? 'takes no reference pictures' : '',
    model.retires_on ? `retires ${model.retires_on}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The cost line of a model: price and plan. */
export function modelCostText(model: ModelInfoDTO): string {
  return [modelPriceText(model), subscriptionText(model)].filter(Boolean).join(' · ');
}

export function listsPrices(models: readonly ModelInfoDTO[]): boolean {
  return models.some((model) => priceText(model) !== '');
}

export function listsSubscription(models: readonly ModelInfoDTO[]): boolean {
  return models.some((model) => model.subscription_included !== undefined);
}

function sortPrice(model: ModelInfoDTO): [number, number] {
  if (modelPriceText(model) === 'Free') return [0, 0];
  const input = model.input_cost_per_million || Infinity;
  return [input, model.output_cost_per_million || Infinity];
}

/** The rows of the picker: every typed word occurs in the id; unknown prices last. */
export function pickModels(
  models: readonly ModelInfoDTO[],
  { search, sort, included }: { search: string; sort: ModelSort; included: boolean },
): ModelInfoDTO[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = models.filter(
    (model) =>
      words.every((word) => model.id.toLowerCase().includes(word)) &&
      (!included || model.subscription_included === true),
  );
  if (sort !== 'price') return rows;
  const compare = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);
  return rows
    .map((model) => ({ model, price: sortPrice(model) }))
    .sort((a, b) => compare(a.price[0], b.price[0]) || compare(a.price[1], b.price[1]))
    .map(({ model }) => model);
}

/**
 * A new connection for a model as the service lists it: the starting context
 * size within what it takes, and the billing of a plan that pays for it.
 */
export function connectionForModel(
  draft: ConnectionDraftValue,
  id: string,
  listed: { model?: ModelInfoDTO | undefined; window: number; planPays: boolean },
): ConnectionDraftValue {
  const included = listed.planPays && listed.model?.subscription_included === true;
  return {
    ...draft,
    model: id,
    context_size: startingContextSize(listed.window),
    listed_context: listed.model?.listed_context ?? 0,
    scroll: setConnectionScrollCacheValue(draft.scroll, 'billing_mode', included ? 'subscription' : ''),
  };
}

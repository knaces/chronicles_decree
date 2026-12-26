import { describe, expect, it } from 'vitest';
import type { ModelInfoDTO } from '@/contracts/wire.generated';
import { formatPrice, modelCostText, pickModels } from '../model-list-helpers';

const model = (id: string, rest: Partial<ModelInfoDTO> = {}): ModelInfoDTO => ({ id, ...rest });

describe('model list helpers', () => {
  it('writes prices short without losing small ones', () => {
    expect([3, 2.5000000000000004, 0.075, 0.0108, 0.00002].map(formatPrice)).toEqual([
      '$3.00', '$2.50', '$0.075', '$0.0108', 'under $0.0001',
    ]);
  });

  it('says only what the list reports', () => {
    expect(modelCostText(model('plain'))).toBe('');
    expect(modelCostText(model('x:free'))).toBe('Free');
    expect(
      modelCostText(
        model('m', {
          input_cost_per_million: 3,
          output_cost_per_million: 15,
          cached_input_cost_per_million: 0.3,
          subscription_included: true,
          subscription_input_multiplier: 2,
        }),
      ),
    ).toBe('$3.00 in, $15.00 out, $0.30 cached per million tokens · In the subscription, input counts 2x');
    expect(modelCostText(model('m', { subscription_included: false }))).toBe('Not in the subscription');
  });

  it('puts unknown prices last and matches every typed word', () => {
    const rows = [
      model('a/unknown'),
      model('b/dear', { input_cost_per_million: 3, output_cost_per_million: 15 }),
      model('b/cheap', { input_cost_per_million: 0.1, output_cost_per_million: 0.2 }),
      model('c/x:free'),
    ];
    const ids = (search: string) =>
      pickModels(rows, { search, sort: 'price', included: false }).map(({ id }) => id);
    expect(ids('')).toEqual(['c/x:free', 'b/cheap', 'b/dear', 'a/unknown']);
    expect(ids('DEAR b')).toEqual(['b/dear']);
  });
});

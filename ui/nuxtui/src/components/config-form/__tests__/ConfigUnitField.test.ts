// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import { mountInApp } from '@/components/container/__tests__/mount';
import { unitText } from '@/shared/units';
import ConfigUnitField from '../ConfigUnitField.vue';

enableAutoUnmount(afterEach);

function mountField(initial: number, kind: 'time' | 'size' = 'time', min = 1) {
  const value = ref(initial);
  const token = ref(0);
  const invalid = ref<string | null>(null);
  const app = mountInApp(
    defineComponent(() => () =>
      h(ConfigUnitField, {
        modelValue: value.value,
        kind,
        min,
        label: 'Length',
        syncToken: token.value,
        'onUpdate:modelValue': (next: number | null) => {
          if (next !== null) value.value = next;
        },
        'onUpdate:invalid': (message: string | null) => (invalid.value = message),
      }),
    ),
  );
  const input = () => app.find('input');
  const shown = () => `${(input().element as HTMLInputElement).value} ${app.find('[data-unit]').text()}`;
  const pick = async (name: string) => {
    app.findComponent(USelect).vm.$emit('update:modelValue', name);
    await nextTick();
  };
  return { value, token, invalid, input, shown, pick };
}

describe('ConfigUnitField', () => {
  it('shows the value in the largest unit that fits', () => {
    expect(mountField(2592000).shown()).toBe('30 days');
    expect(mountField(5400).shown()).toBe('90 minutes');
    expect(mountField(268435456, 'size').shown()).toBe('256 MB');
    expect(mountField(1025, 'size').shown()).toBe('1025 bytes');
    expect(mountField(0, 'time', 0).shown()).toBe('0 seconds');
  });

  it('stores seconds, keeps the unit while typing and the number when the unit changes', async () => {
    const field = mountField(3600);
    await field.input().setValue('24');
    expect(field.value.value).toBe(86400);
    expect(field.shown()).toBe('24 hours');
    await field.pick('minutes');
    expect(field.value.value).toBe(1440);
    expect(field.shown()).toBe('24 minutes');
  });

  it('keeps the value when emptied, and refuses part numbers and too little', async () => {
    const field = mountField(3600);
    await field.input().setValue('');
    await field.input().trigger('blur');
    expect(field.shown()).toBe('1 hour');
    await field.input().setValue('0');
    expect(field.invalid.value).toContain('at least 1');
    await field.input().setValue('1.5');
    expect(field.invalid.value).toContain('integer');
    await field.pick('days');
    expect(field.invalid.value).toBeNull();
    expect(field.value.value).toBe(86400);
  });

  it('picks the unit anew for a value from elsewhere and after a cancel', async () => {
    const field = mountField(3600);
    field.value.value = 120;
    await nextTick();
    expect(field.shown()).toBe('2 minutes');
    await field.input().setValue('60');
    expect(field.shown()).toBe('60 minutes');
    field.token.value += 1;
    await nextTick();
    expect(field.shown()).toBe('1 hour');
  });

  it('writes a value as text', () => {
    expect(unitText('time', 86400)).toBe('1 day');
    expect(unitText('time', 60)).toBe('1 minute');
    expect(unitText('size', 268435456)).toBe('256 MB');
  });
});

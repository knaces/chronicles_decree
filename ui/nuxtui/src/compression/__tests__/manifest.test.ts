import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BASE_TIER,
  CANARY_GOLDENS,
  CANARY_TEXT,
  CompressionNotSupportedError,
  LARGE_TIER,
  canonicalModel,
  canonicalQuantize,
  resolveModelSelection,
} from '../manifest';

describe('model manifest', () => {
  it('pins 40-hex revisions with same-repo tokenizer.json sources', () => {
    for (const tier of [LARGE_TIER, BASE_TIER]) {
      expect(tier.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(tier.repo).toContain('/');
    }
    expect(LARGE_TIER.tokenizerKind).toBe('xlm-roberta');
    expect(BASE_TIER.tokenizerKind).toBe('bert');
  });

  it('records the verified HF files per tier', () => {
    expect(LARGE_TIER.files.int8?.file).toBe('onnx/model_q8.onnx');
    expect(LARGE_TIER.files.int8?.externalDataFile).toBe('onnx/model_q8.onnx_data');
    expect(LARGE_TIER.files.fp16?.file).toBe('onnx/model_fp16.onnx');
    expect(BASE_TIER.files.int8?.file).toBe('onnx/model_quantized.onnx');
    expect(BASE_TIER.files.fp16).toBeUndefined();
  });
});

describe('resolveModelSelection', () => {
  it('adapter present -> large int8 on the wasm EP (q8 is correctness-gated to WASM)', () => {
    for (const q of ['auto', 'int8'] as const) {
      const sel = resolveModelSelection(true, q);
      expect(sel.tier.id).toBe('large');
      expect(sel.quantize).toBe('int8');
      expect(sel.file.file).toBe('onnx/model_q8.onnx');
      expect(sel.ep).toBe('wasm');
    }
  });

  it('adapter absent -> base int8 on the wasm EP (auto and int8)', () => {
    for (const q of ['auto', 'int8'] as const) {
      const sel = resolveModelSelection(false, q);
      expect(sel.tier.id).toBe('base');
      expect(sel.quantize).toBe('int8');
      expect(sel.file.file).toBe('onnx/model_quantized.onnx');
      expect(sel.ep).toBe('wasm');
    }
  });

  it('a forced tier bypasses the adapter probe; auto keeps the probe', () => {
    // Forced base even with an adapter; forced large even without one.
    expect(resolveModelSelection(true, 'auto', 'base').tier.id).toBe('base');
    expect(resolveModelSelection(false, 'auto', 'large').tier.id).toBe('large');
    expect(resolveModelSelection(false, 'int8', 'large').ep).toBe('wasm');
    expect(resolveModelSelection(true, 'auto', 'auto').tier.id).toBe('large');
    expect(resolveModelSelection(false, 'auto', 'auto').tier.id).toBe('base');
    expect(resolveModelSelection(false, 'auto').tier.id).toBe('base');
  });

  it('fp16 still requires a probed adapter even with a forced large tier', () => {
    expect(resolveModelSelection(true, 'fp16', 'large').ep).toBe('webgpu');
    expect(() => resolveModelSelection(false, 'fp16', 'large')).toThrow(
      CompressionNotSupportedError,
    );
    expect(() => resolveModelSelection(true, 'fp16', 'base')).toThrow(
      CompressionNotSupportedError,
    );
  });

  it('fp16 is valid only for large with an adapter, on the reserved webgpu EP', () => {
    const sel = resolveModelSelection(true, 'fp16');
    expect(sel.tier.id).toBe('large');
    expect(sel.quantize).toBe('fp16');
    expect(sel.file.file).toBe('onnx/model_fp16.onnx');
    expect(sel.ep).toBe('webgpu');
    expect(() => resolveModelSelection(false, 'fp16')).toThrow(CompressionNotSupportedError);
  });
});

describe('canonicalModel', () => {
  it('mirrors the app config: unknown values become auto', () => {
    expect(canonicalModel('base')).toBe('base');
    expect(canonicalModel('large')).toBe('large');
    expect(canonicalModel('auto')).toBe('auto');
    expect(canonicalModel('BASE')).toBe('auto');
    expect(canonicalModel(undefined)).toBe('auto');
    expect(canonicalModel(3)).toBe('auto');
  });
});

describe('canonicalQuantize', () => {
  it('mirrors the sidecar: unknown values become auto', () => {
    expect(canonicalQuantize('fp16')).toBe('fp16');
    expect(canonicalQuantize('int8')).toBe('int8');
    expect(canonicalQuantize('AUTO')).toBe('auto');
    expect(canonicalQuantize(undefined)).toBe('auto');
    expect(canonicalQuantize(3)).toBe('auto');
  });
});

describe('canary constants', () => {
  it('goldens pin the exact recorded sidecar canary outputs per tier', () => {
    const fixtures = JSON.parse(
      readFileSync(
        new URL('../../../tests/fixtures/compression-parity.json', import.meta.url),
        'utf8',
      ),
    ) as Array<{ id: string; model: string; input: string; expected_text: string }>;
    const canaries = fixtures.filter((f) => f.id === 'canary');
    expect(canaries).toHaveLength(2);
    for (const canary of canaries) {
      // The worker canary must run the byte-identical recorded input.
      expect(canary.input).toBe(CANARY_TEXT);
      const tier = canary.model.includes('xlm-roberta-large') ? 'large' : 'base';
      expect(CANARY_GOLDENS[tier]).toBe(canary.expected_text);
    }
    expect(CANARY_GOLDENS.large).toBeTruthy();
    expect(CANARY_GOLDENS.base).toBeTruthy();
  });
});

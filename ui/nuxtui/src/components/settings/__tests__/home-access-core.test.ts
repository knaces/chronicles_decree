import { describe, expect, it } from 'vitest';
import type { HomeaccessStatus } from '@/contracts/wire.generated';
import {
  formChanged,
  formFromStatus,
  fullName,
  homeAccessMoving,
  homeAccessView,
  tokenNeeded,
} from '../admin/home-access-core';

const NOW = 1_800_000_000_000;

function status(edit: Partial<HomeaccessStatus> = {}): HomeaccessStatus {
  return {
    settings: { enabled: true, provider: 'duckdns', name: 'tale.duckdns.org', address_mode: 'lan', fixed_address: '', port: 443 },
    token_saved: true,
    state: 'on',
    url: 'https://tale.duckdns.org',
    address: '192.168.1.20',
    lan_address: '192.168.1.20',
    tailscale_address: '',
    error: '',
    certificate_expires_at: NOW + 60 * 86_400_000,
    certificate_error: '',
    name_check: 'ok',
    tailscale: { state: 'off', url: '', approve_url: '', error: '' },
    ...edit,
  };
}

describe('home access texts', () => {
  it('says how long a working certificate lasts', () => {
    expect(homeAccessView(status(), NOW)).toMatchObject({ label: 'On', color: 'success' });
    expect(homeAccessView(status(), NOW).text).toContain('60 days');
  });

  it('keeps the days left in view while renewal fails', () => {
    const view = homeAccessView(status({ certificate_error: 'rate limited' }), NOW);
    expect(view.color).toBe('warning');
    expect(view.text).toContain('60 days');
    expect(view.text).toContain('rate limited');
  });

  it('names the exception to add when the router hides the name', () => {
    expect(homeAccessView(status({ name_check: 'blocked' }), NOW).text).toContain('add tale.duckdns.org');
  });

  it('shows why the address does not work', () => {
    expect(homeAccessView(status({ state: 'problem', error: 'port 443 cannot be used' }), NOW)).toMatchObject({
      color: 'error',
      text: 'port 443 cannot be used',
    });
  });
});

describe('home access form', () => {
  it('needs a token again for another provider', () => {
    const form = formFromStatus(status());
    expect(tokenNeeded(form, status())).toBe(false);
    form.provider = 'cloudflare';
    expect(tokenNeeded(form, status())).toBe(true);
  });

  it('counts only real changes', () => {
    const form = formFromStatus(status());
    expect(formChanged(form, status())).toBe(false);
    form.token = 'new';
    expect(formChanged(form, status())).toBe(true);
  });

  it('reads the state again only while something is under way', () => {
    expect(homeAccessMoving(status())).toBe(false);
    expect(homeAccessMoving(status({ state: 'off' }))).toBe(false);
    expect(homeAccessMoving(status({ state: 'certificate' }))).toBe(true);
    expect(homeAccessMoving(status({ tailscale: { state: 'approval', url: '', approve_url: 'x', error: '' } }))).toBe(true);
  });

  it('completes only a bare DuckDNS name', () => {
    expect(fullName({ provider: 'duckdns', name: ' tale ' })).toBe('tale.duckdns.org');
    expect(fullName({ provider: 'duckdns', name: 'tale.duckdns.org' })).toBe('tale.duckdns.org');
    expect(fullName({ provider: 'cloudflare', name: 'tale.example.com' })).toBe('tale.example.com');
  });
});

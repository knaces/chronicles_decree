import { describe, expect, it } from 'vitest';
import type { ServerSetup } from '@/contracts/wire.generated';
import { answersNow, listenFor, networkUrl, reachOf, settingsPatch, suggested } from '../server-setup';

const setup = (over: Partial<ServerSetup> = {}): ServerSetup => ({
  listen: '127.0.0.1:8080',
  listen_fixed: '',
  network_address: '192.168.1.20',
  data_dir: '/data',
  os: 'linux',
  remote: false,
  password_needed: false,
  meaning_allowed: false,
  server_compression: true,
  companion_used: true, companion_installed: false,
  companion_command: '',
  ...over,
});

describe('server-setup', () => {
  it('reads who can reach an address', () => {
    for (const listen of ['127.0.0.1:80', '127.1.2.3:80', 'localhost:80', '[::1]:80']) expect(reachOf(listen)).toBe('local');
    for (const listen of ['0.0.0.0:80', ':80', '[::]:80', '192.168.1.5:80']) expect(reachOf(listen)).toBe('network');
  });

  it('keeps the port, and an address that already fits', () => {
    expect(listenFor('network', '127.0.0.1:9000')).toBe('0.0.0.0:9000');
    expect(listenFor('local', '[::]:9000')).toBe('127.0.0.1:9000');
    expect(listenFor('network', '192.168.1.5:9000')).toBe('192.168.1.5:9000');
  });

  it('says what other devices open', () => {
    expect(networkUrl(setup())).toBe('http://192.168.1.20:8080');
    expect(networkUrl(setup({ listen: '10.0.0.4:80' }))).toBe('http://10.0.0.4');
    expect(networkUrl(setup({ network_address: '' }))).toBe('');
  });

  it('suggests by use, and leaves an address alone that cannot change from here', () => {
    expect(suggested('alone', setup())).toEqual({ reach: 'local', meaning: true, compression: true, companion: true });
    expect(suggested('several', setup())).toEqual({ reach: 'network', meaning: false, compression: true, companion: true });
    const docker = setup({ listen: '0.0.0.0:8080', listen_fixed: 'address', remote: true });
    expect(suggested('alone', docker).reach).toBe('network');
  });

  it('patches only what differs', () => {
    expect(settingsPatch(answersNow(setup()), setup())).toEqual({});
    expect(settingsPatch(suggested('several', setup()), setup())).toEqual({
      server: { listen: '0.0.0.0:8080' },
    });
    expect(settingsPatch({ ...answersNow(setup()), companion: false }, setup())).toEqual({
      companion: { enabled: false },
    });
    const fixed = setup({ listen_fixed: 'address' });
    expect(settingsPatch({ ...answersNow(fixed), reach: 'network' }, fixed)).toEqual({});
  });
});

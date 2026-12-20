import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractError, sharedFileDownloadUrl } from '../transport';
import { sync } from '../facade';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shared file download URL', () => {
  it('builds origin-root shared file download URLs with encoded names and optional root', () => {
    expect(sharedFileDownloadUrl('starter-universe.json')).toBe(
      '/shared-files/starter-universe.json',
    );
    expect(sharedFileDownloadUrl('starter-universe.json', 'public')).toBe(
      '/shared-files/starter-universe.json?root=public',
    );
    expect(sharedFileDownloadUrl('my file.json', 'profile')).toBe(
      '/shared-files/my%20file.json?root=profile',
    );
    expect(sharedFileDownloadUrl('a/b.json', 'profile')).toBe(
      '/shared-files/a%2Fb.json?root=profile',
    );
  });

  it('exposes the same helper through sync.library.shared.downloadUrl', () => {
    expect(sync.library.shared.downloadUrl('starter-universe.json')).toBe(
      '/shared-files/starter-universe.json',
    );
    expect(sync.library.shared.downloadUrl('my file.json', 'profile')).toBe(
      '/shared-files/my%20file.json?root=profile',
    );
  });

  it('uses the same location origin as other API requests when present', () => {
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:8080' });
    expect(sharedFileDownloadUrl('a.json', 'profile')).toBe(
      'http://127.0.0.1:8080/shared-files/a.json?root=profile',
    );
    expect(sync.library.shared.downloadUrl('a.json')).toBe(
      'http://127.0.0.1:8080/shared-files/a.json',
    );
  });

  it('fails loud with ContractError on an empty file name', () => {
    expect(() => sharedFileDownloadUrl('')).toThrow(ContractError);
    expect(() => sharedFileDownloadUrl('')).toThrow(/non-empty name/);
    expect(() => sync.library.shared.downloadUrl('')).toThrow(/non-empty name/);
  });
});

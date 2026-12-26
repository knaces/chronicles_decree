import type { HomeaccessStatus } from '@/contracts/wire.generated';

// Texts and choices of the "Other devices" section. Pure, so tests run in Node.

export type HomeAccessProvider = 'duckdns' | 'cloudflare' | 'desec';
export type HomeAccessAddressMode = 'lan' | 'tailscale' | 'fixed';

export interface HomeAccessForm {
  provider: HomeAccessProvider;
  name: string;
  token: string;
  address_mode: HomeAccessAddressMode;
  fixed_address: string;
  port: number;
}

interface ProviderText {
  value: HomeAccessProvider;
  label: string;
  description: string;
  namePlaceholder: string;
  tokenHelp: string;
  link: string;
  linkLabel: string;
}

export const HOME_ACCESS_PROVIDERS: readonly ProviderText[] = [
  {
    value: 'duckdns',
    label: 'DuckDNS (free name)',
    description:
      'Sign in on duckdns.org and add a name there. The token is at the top of that page. Use a name that nothing else uses, because the app points it at this computer.',
    namePlaceholder: 'myname.duckdns.org',
    tokenHelp: 'The token at the top of duckdns.org. It covers every name in that DuckDNS account.',
    link: 'https://www.duckdns.org',
    linkLabel: 'Open duckdns.org',
  },
  {
    value: 'cloudflare',
    label: 'Cloudflare (your domain)',
    description:
      'For a domain managed by Cloudflare. Create an API token with the permissions Zone: Read and DNS: Edit, limited to that domain.',
    namePlaceholder: 'chronicles.example.com',
    tokenHelp: 'An API token, not the global API key. Permissions: Zone: Read and DNS: Edit for this domain only.',
    link: 'https://dash.cloudflare.com/profile/api-tokens',
    linkLabel: 'Create a Cloudflare token',
  },
  {
    value: 'desec',
    label: 'deSEC (your domain)',
    description:
      'For a domain managed by deSEC, or a dedyn.io name you already have. New free dedyn.io names have been paused by deSEC since September 2026.',
    namePlaceholder: 'chronicles.example.com',
    tokenHelp: 'A token from deSEC. It can be limited to this name.',
    link: 'https://desec.io/tokens',
    linkLabel: 'Open deSEC tokens',
  },
];

export function providerText(id: string): ProviderText {
  return HOME_ACCESS_PROVIDERS.find((entry) => entry.value === id) ?? HOME_ACCESS_PROVIDERS[0]!;
}

export function formFromStatus(status: HomeaccessStatus | null): HomeAccessForm {
  const s = status?.settings;
  return {
    provider: providerText(s?.provider ?? '').value,
    name: s?.name ?? '',
    token: '',
    address_mode: (s?.address_mode || 'lan') as HomeAccessAddressMode,
    fixed_address: s?.fixed_address ?? '',
    port: s?.port || 443,
  };
}

/** The whole name: DuckDNS names may be typed without their ending. */
export function fullName(form: Pick<HomeAccessForm, 'provider' | 'name'>): string {
  const name = form.name.trim();
  return form.provider === 'duckdns' && !name.includes('.') ? `${name}.duckdns.org` : name;
}

/** Whether the form asks for something other than what is saved. */
export function formChanged(form: HomeAccessForm, status: HomeaccessStatus | null): boolean {
  const saved = formFromStatus(status);
  return (Object.keys(saved) as (keyof HomeAccessForm)[]).some((key) => form[key] !== saved[key]);
}

/** A token is only optional while the saved one belongs to the same provider. */
export function tokenNeeded(form: HomeAccessForm, status: HomeaccessStatus | null): boolean {
  return !(status?.token_saved && status.settings.provider === form.provider);
}

export function addressItems(status: HomeaccessStatus | null) {
  const label = (text: string, address: string | undefined) => `${text} (${address || 'not found'})`;
  return [
    { value: 'lan', label: label('Home network', status?.lan_address) },
    { value: 'tailscale', label: label('Tailscale', status?.tailscale_address) },
    { value: 'fixed', label: 'Another address' },
  ];
}

export const ADDRESS_NOTES: Readonly<Record<HomeAccessAddressMode, string>> = {
  lan: 'Works for devices on your home network.',
  tailscale: 'Works at home and away, for devices with Tailscale on.',
  fixed: 'For containers and unusual networks.',
};

export interface HomeAccessView {
  label: string;
  color: 'success' | 'info' | 'warning' | 'error' | 'neutral';
  text: string;
}

const DAY_MS = 86_400_000;

function daysLeft(until: number, now: number): string {
  const days = Math.max(0, Math.floor((until - now) / DAY_MS));
  return days === 1 ? '1 day' : `${days} days`;
}

/** The state in words, worst news first. */
export function homeAccessView(status: HomeaccessStatus, now: number): HomeAccessView {
  const name = status.settings.name;
  if (status.state === 'off') return { label: 'Off', color: 'neutral', text: '' };
  if (status.state === 'problem') {
    return { label: 'Not working', color: 'error', text: status.error || 'Starting.' };
  }
  if (status.state === 'certificate') {
    return status.certificate_error
      ? {
          label: 'Trying again',
          color: 'warning',
          text: `No certificate yet. The app keeps trying by itself. Last answer: ${status.certificate_error}`,
        }
      : {
          label: 'Getting the certificate',
          color: 'info',
          text: 'This usually takes one or two minutes, with DuckDNS sometimes longer. You can leave this page.',
        };
  }
  if (status.certificate_error) {
    return {
      label: 'On, renewal failing',
      color: 'warning',
      text: `The certificate still works for ${daysLeft(status.certificate_expires_at, now)} and the app keeps trying to renew it. Last answer: ${status.certificate_error}`,
    };
  }
  if (status.error) return { label: 'On, with a problem', color: 'warning', text: status.error };
  if (status.name_check === 'blocked') {
    return {
      label: 'On, but hidden by your router',
      color: 'warning',
      text: `Your router hides names that point to home addresses. In its settings, look for "DNS rebind protection" and add ${name} as an exception. Tailscale below avoids this.`,
    };
  }
  if (status.name_check === 'waiting') {
    return {
      label: 'On, name still spreading',
      color: 'info',
      text: 'The new address has not reached your network yet. This can take from a few minutes to an hour.',
    };
  }
  return {
    label: 'On',
    color: 'success',
    text: `The certificate is valid for ${daysLeft(status.certificate_expires_at, now)} and renews by itself.`,
  };
}

/** Something is about to change without the user doing anything here. */
export function homeAccessMoving(status: HomeaccessStatus | null): boolean {
  if (!status) return false;
  return (
    status.tailscale.state === 'approval' ||
    (status.state !== 'off' && (status.state !== 'on' || status.name_check !== 'ok'))
  );
}

export const TAILSCALE_TEXT: Readonly<Record<string, string>> = {
  missing: 'Tailscale is not installed on this computer.',
  stopped: 'Tailscale is installed but not connected. Open it and sign in.',
  off: 'Tailscale gives this computer its own address with a certificate. You need no domain and no token.',
  approval: 'Tailscale asks you to allow this once. Open its page, allow it, and come back; this page notices by itself.',
  on: 'Open this address on any device with Tailscale on, at home or away.',
};

import type { UciConfig } from '../api/types';

// netui.config get, as the router plugin answers it (openwrt/files/usr/share/
// rpcd/ucode/netui-config): a config with credentials replaced. Used by the
// demo and the test router for read-only sessions.

const HIDDEN = '********';

export const CONFIG_PACKAGES = [
  'network', 'wireless', 'dhcp', 'firewall', 'system', 'sqm', 'upnpd', 'ddns', 'wifi_schedule',
  'usteer', 'nlbwmon', 'mwan3', 'adblock-fast', 'opennds', 'https-dns-proxy', 'dropbear',
];

export function isSecretOption(name: string): boolean {
  if (name === 'public_key') return false;
  return /password|passwd|passphrase|secret|token|(^|_)psk$|_key$|^wep_key[0-9]$|^key[0-9]?$|^r[01]kh$|^pin(code)?$|^puk$|faskey|_pwd$|_pass$|(auth|pass|private)key|cookie|credential/i.test(name);
}

const URL_OPTIONS = new Set(['update_url', 'check_url', 'proxy', 'resolver_url']);

function scrubUrl(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  return val
    .replace(/(:\/\/)[^/@]+@/, `$1${HIDDEN}@`)
    .replace(/(\?[^#]*)/, (q) => q.replace(/(=)[^&]*/g, `$1${HIDDEN}`));
}

export function maskConfig(cfg: UciConfig): UciConfig {
  const out: UciConfig = {};
  for (const [name, s] of Object.entries(cfg)) {
    out[name] = Object.fromEntries(
      Object.entries(s).map(([k, v]) => {
        if (!k.startsWith('.') && isSecretOption(k)) return [k, Array.isArray(v) ? [HIDDEN] : HIDDEN];
        if (!k.startsWith('.') && URL_OPTIONS.has(k)) return [k, Array.isArray(v) ? v.map(scrubUrl) : scrubUrl(v)];
        return [k, v];
      }),
    ) as typeof s;
  }
  return out;
}

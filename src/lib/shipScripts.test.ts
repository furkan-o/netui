import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The shell scripts the package installs, checked for syntax: ucode inside
// single quotes ends at the first apostrophe in a comment, and the router
// would only say so when the firewall reloads.
const DIR = 'openwrt/files/usr/share/netui';

const ETC = 'openwrt/files/etc';

describe('shipped shell scripts', () => {
  const files = [
    ...readdirSync(DIR).filter((f) => f.endsWith('.sh')).map((f) => `${DIR}/${f}`),
    ...readdirSync(`${ETC}/hotplug.d/net`).map((f) => `${ETC}/hotplug.d/net/${f}`),
    ...readdirSync(`${ETC}/hotplug.d/iface`).map((f) => `${ETC}/hotplug.d/iface/${f}`),
    ...readdirSync(`${ETC}/init.d`).map((f) => `${ETC}/init.d/${f}`),
  ];
  for (const f of files) {
    it(`${f.slice(f.lastIndexOf('/') + 1)} parses`, () => {
      expect(() => execFileSync('sh', ['-n', f], { stdio: 'pipe' })).not.toThrow();
    });
  }
});

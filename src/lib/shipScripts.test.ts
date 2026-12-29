import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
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

// A firmware image does not have netui: whatever /lib/upgrade/netui.sh does not
// list is gone after an upgrade, silently (the approval hook once was not there).
describe('kept over a firmware upgrade', () => {
  const all = readdirSync('openwrt/files', { recursive: true, withFileTypes: true })
    .filter((f) => !f.isDirectory())
    .map((f) => `${f.parentPath.slice('openwrt/files'.length)}/${f.name}`);
  const kept = /find ([\s\S]*?)\\\( -type f/.exec(readFileSync('openwrt/files/lib/upgrade/netui.sh', 'utf8'))![1]!.split(/[\s\\]+/).filter(Boolean);
  it('lists every file the package installs', () => {
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((f) => !kept.some((k) => (k.endsWith('/') ? f.startsWith(k) : f === k)))).toEqual([]);
  });
  it('keeps the start link of the init script', () => {
    const start = /^START=(\d+)/m.exec(readFileSync(`${ETC}/init.d/netui`, 'utf8'))![1];
    expect(kept).toContain(`/etc/rc.d/S${start}netui`);
  });
});

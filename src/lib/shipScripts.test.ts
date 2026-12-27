import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The shell scripts the package installs, checked for syntax: ucode inside
// single quotes ends at the first apostrophe in a comment, and the router
// would only say so when the firewall reloads.
const DIR = 'openwrt/files/usr/share/netui';

describe('shipped shell scripts', () => {
  for (const f of readdirSync(DIR).filter((f) => f.endsWith('.sh'))) {
    it(`${f} parses`, () => {
      expect(() => execFileSync('sh', ['-n', `${DIR}/${f}`], { stdio: 'pipe' })).not.toThrow();
    });
  }
});

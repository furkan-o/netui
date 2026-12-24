// What an AR8327/AR8337 does with a network config, for tests: `swconfig load`
// (package swconfig, uci.c) and the chip's driver (OpenWrt's generic
// ar8327.c: ar8327_sw_set_ports, ar8327_vtu_load_vlan, ar8327_setup_port),
// ported line by line. A test can then check where traffic goes, not only
// what was written.

import type { UciConfig } from '../src/api/types';

export interface PortState {
  /** VLAN of untagged traffic, in and out. */
  native?: number;
  /** VLANs sent and received tagged. */
  tagged: number[];
}

export function ar8327(network: UciConfig, ports = 7): PortState[] {
  const vlanId = new Map<number, number>();
  const table = new Map<number, number[]>();
  const pvid = Array<number>(ports).fill(0);
  const alwaysTagged = Array<boolean>(ports).fill(false);
  const idOf = (index: number) => vlanId.get(index) ?? index;

  const sections = Object.values(network)
    .filter((s) => s['.type'] === 'switch_vlan')
    .sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
  for (const s of sections) {
    const index = parseInt(s.vlan as string, 10);
    if (typeof s.vid === 'string') vlanId.set(index, parseInt(s.vid, 10));
    // swconfig reads string options only: a list is skipped.
    if (typeof s.ports !== 'string') continue;
    const members: number[] = [];
    for (const t of s.ports.split(/\s+/).filter(Boolean)) {
      const port = parseInt(t, 10);
      if (t.endsWith('t')) {
        if (index === pvid[port]) alwaysTagged[port] = true;
      } else {
        alwaysTagged[port] = false;
        pvid[port] = index;
      }
      members.push(port);
    }
    table.set(index, members);
  }

  return pvid.map((own, port) => {
    const state: PortState = { tagged: [] };
    for (const [index, members] of table) {
      if (!members.includes(port)) continue;
      const vid = idOf(index);
      if (alwaysTagged[port] || idOf(own) !== vid) state.tagged.push(vid);
      else state.native = vid;
    }
    state.tagged.sort((a, b) => a - b);
    return state;
  });
}

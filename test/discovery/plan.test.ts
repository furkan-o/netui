// The discovery relay test's firewall configs, made by the model itself: a
// LAN (input accepted) and an isolated IoT network (input refused), and the
// LAN shared with a printer on IoT for printing, relay installed. "norule" is
// the same without the multicast DNS rule the share adds, to show it is what
// lets the IoT network's answers reach the relay.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { UciConfig, UciSection } from '../../src/api/types';
import { stageOn, FakeRouter } from '../fakeRouter';
import type { Client } from '../../src/model/clients';
import type { Subnet } from '../../src/model/network';
import { planShare } from '../../src/model/sharing';

const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
];
const printer: Client = { mac: '02:00:00:00:10:02', name: 'printer', ip: '192.168.10.2', network: 'iot', randomMac: false, reservation: { section: 'r', ip: '192.168.10.2' } };

const rows: [string, string, Record<string, unknown>][] = [
  ['@d', 'defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
  // (No netifd in the container: zones name their bridge, as in test/fw.)
  ['zlan', 'zone', { name: 'lan', network: ['lan'], device: ['br-lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
  ['ziot', 'zone', { name: 'iot', network: ['iot'], device: ['br-iot'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
  ['iotdhcp', 'rule', { name: 'IoT DHCP', src: 'iot', proto: 'udp', dest_port: '67', target: 'ACCEPT' }],
];

function base(): UciConfig {
  const out: UciConfig = {};
  rows.forEach(([n, type, values], i) => {
    const anon = n.startsWith('@');
    const id = anon ? `cfg${i}` : n;
    out[id] = { '.name': id, '.type': type, '.anonymous': anon, '.index': i, ...values } as UciSection;
  });
  return out;
}

/** UCI text, as /etc/config/firewall holds it. */
function text(fw: UciConfig): string {
  return Object.values(fw)
    .sort((a, b) => a['.index'] - b['.index'])
    .map((s) => {
      const head = `config ${s['.type']}${s['.anonymous'] ? '' : ` '${s['.name']}'`}`;
      const opts = Object.entries(s)
        .filter(([k]) => !k.startsWith('.'))
        .flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `\tlist ${k} '${x}'`) : [`\toption ${k} '${v}'`]));
      return [head, ...opts, ''].join('\n');
    })
    .join('\n');
}

it('writes the configs', () => {
  const fw = base();
  const plan = planShare({ verb: 'print', src: { kind: 'network', network: 'lan' }, dest: { kind: 'device', mac: printer.mac } }, { fw, subnets, clients: [printer] }, true);
  if (!plan.ok) throw new Error(plan.error);
  const shared = stageOn(new FakeRouter({ firewall: fw }), plan.ops).firewall!;
  expect(shared.netui_mdns_iot).toBeDefined();
  const norule = structuredClone(shared);
  delete norule.netui_mdns_iot;
  mkdirSync('out/discovery', { recursive: true });
  writeFileSync('out/discovery/shared.uci', text(shared));
  writeFileSync('out/discovery/norule.uci', text(norule));
  // And nothing shared: the relay's config goes back to what it was.
  writeFileSync('out/discovery/none.uci', text(base()));
});

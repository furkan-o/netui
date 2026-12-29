import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Client } from './clients';
import type { Subnet } from './network';
import { blockedFull, agoLabel, endLabel, groupAttempts, parseBlocked, parseBlockedSet, parseDuration, watchOn, watchOps } from './blocked';

// The set as nft printed it in the 25.12.6 rootfs container
// (scripts/test-discovery.sh's network, a camera on IoT trying the LAN).
const V4 = `table inet fw4 {
	set netui_blocked4 {
		type ipv4_addr . ipv4_addr . inet_proto . inet_service
		size 4096
		flags dynamic,timeout
		counter
		timeout 7d
		elements = { 192.168.10.5 . 192.168.10.1 . tcp . 22 counter packets 1 bytes 60 expires 6d23h59m59s995ms,
			     192.168.10.5 . 192.168.1.50 . tcp . 445 counter packets 2 bytes 120 expires 6d22h59m59s973ms,
			     192.168.10.5 . 192.168.1.50 . udp . 137 counter packets 9 bytes 120 expires 4d }
	}
}
`;
const V6 = `table inet fw4 {
	set netui_blocked6 {
		type ipv6_addr . ipv6_addr . inet_proto . inet_service
		size 4096
		flags dynamic,timeout
		counter
		timeout 7d
		elements = { fd00:10::5 . 2001:db8::50 . tcp . 8080 counter packets 3 bytes 180 expires 6d23h59m }
	}
}
`;
const EMPTY = V4.replace(/\t\telements[\s\S]*?\}\n/, '');

const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
];
const camera: Client = { mac: 'aa:00:00:00:00:05', name: 'camera', ip: '192.168.10.5', ip6: ['fd00:10::5'], network: 'iot', randomMac: false } as Client;
const laptop: Client = { mac: 'aa:00:00:00:00:50', name: 'laptop', ip: '192.168.1.50', ip6: ['2001:db8::50'], network: 'lan', randomMac: false } as Client;

describe('parsing', () => {
  it('reads durations', () => {
    expect(parseDuration('6d23h59m59s995ms')).toBeCloseTo(604799.995);
    expect(parseDuration('7d')).toBe(604800);
  });

  it('reads each element with its count and how long ago it was last tried', () => {
    expect(parseBlockedSet(V4)).toEqual([
      { src: '192.168.10.5', dst: '192.168.10.1', proto: 'tcp', port: 22, count: 1, agoS: 0 },
      { src: '192.168.10.5', dst: '192.168.1.50', proto: 'tcp', port: 445, count: 2, agoS: 3600 },
      { src: '192.168.10.5', dst: '192.168.1.50', proto: 'udp', port: 137, count: 9, agoS: 259200 },
    ]);
    expect(parseBlockedSet(EMPTY)).toEqual([]);
    // Cut short by the size limit (no closing brace): what was read still counts, the torn last element does not.
    const cut = V4.slice(0, V4.indexOf('udp . 137') + 6);
    expect(parseBlockedSet(cut).map((x) => x.port)).toEqual([22, 445]);
    expect(parseBlocked({ on: true, partial: false, v4: V4, v6: V6 })).toHaveLength(4);
  });
});

describe('grouping', () => {
  it('puts attempts together by who tried what, most first, and names the router', () => {
    const g = groupAttempts(parseBlocked({ on: true, partial: false, v4: V4, v6: V6 }), [camera, laptop], subnets);
    expect(g.map((x) => [endLabel(x.from), endLabel(x.to), x.count, x.services])).toEqual([
      ['camera (IoT)', 'laptop (LAN)', 14, ['File sharing', 'Web (8080)']],
      ['camera (IoT)', 'This router', 1, ['SSH']],
    ]);
    expect(g[0]!.agoS).toBe(60);
  });

  it('keeps an address no device has', () => {
    const g = groupAttempts(parseBlockedSet(V4), [laptop], subnets);
    expect(endLabel(g[0]!.from)).toBe('192.168.10.5 (IoT)');
  });

  it('says how long ago', () => {
    expect(agoLabel(30)).toBe('just now');
    expect(agoLabel(600)).toBe('10 min ago');
    expect(agoLabel(7200)).toBe('2 h ago');
    expect(agoLabel(3 * 86400)).toBe('3 days ago');
  });
});

describe('on and off', () => {
  it('adds the section and the include, and deletes it again', () => {
    const fw: UciConfig = {};
    const on = stageOn(new FakeRouter({ firewall: fw }), watchOps(fw, true)).firewall!;
    expect(watchOn(on)).toBe(true);
    expect(on.netui_limits).toMatchObject({ '.type': 'include', path: '/usr/share/netui/limits.sh' });
    expect(watchOps(on, true)).toEqual([]);
    const off = stageOn(new FakeRouter({ firewall: on }), watchOps(on, false)).firewall!;
    expect(watchOn(off)).toBe(false);
    expect(off.netui_limits).toBeDefined();
  });
});

describe('a full list', () => {
  const set = (n: number, v6 = false) =>
    `table inet fw4 {\n\tset x {\n\t\ttimeout 7d\n\t\telements = { ${Array.from({ length: n }, (_, i) => `${v6 ? 'fd00::1 . fd00::2' : '192.168.1.1 . 192.168.2.1'} . tcp . ${i + 1} counter packets 1 bytes 60 expires 6d`).join(', ')} }\n\t}\n}`;
  it('counts IPv4 and IPv6 apart: each list has its own room', () => {
    expect(blockedFull({ on: true, partial: false, v4: set(600), v6: set(500, true) })).toBe(false);
    expect(blockedFull({ on: true, partial: false, v4: set(1024), v6: '' })).toBe(true);
  });
});

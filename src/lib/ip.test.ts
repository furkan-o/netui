import { describe, expect, it } from 'vitest';
import {
  isPrivateRange,
  formatIPv4,
  hostAt,
  hostOffset,
  inSubnet,
  inSubnet6,
  ipv4Scope,
  isIPv4,
  isIPv6,
  netmaskToPrefix,
  networkAddress,
  parseCidr,
  parseIPv4,
  parseIPv6,
  parseIPv6Cidr,
  prefixToNetmask,
} from './ip';

describe('ip', () => {
  it('round-trips IPv4', () => {
    expect(parseIPv4('192.168.1.1')).toBe(0xc0a80101);
    expect(formatIPv4(0xc0a80101)).toBe('192.168.1.1');
    expect(formatIPv4(parseIPv4('255.255.255.255')!)).toBe('255.255.255.255');
  });

  it('rejects invalid IPv4', () => {
    for (const bad of ['256.0.0.1', '1.2.3', '1.2.3.4.5', '01.2.3.a', '', '1..2.3']) {
      expect(isIPv4(bad)).toBe(false);
    }
  });

  it('converts between prefix and netmask', () => {
    expect(prefixToNetmask(24)).toBe('255.255.255.0');
    expect(prefixToNetmask(0)).toBe('0.0.0.0');
    expect(prefixToNetmask(32)).toBe('255.255.255.255');
    expect(netmaskToPrefix('255.255.255.0')).toBe(24);
    expect(netmaskToPrefix('255.255.0.255')).toBeNull();
    expect(() => prefixToNetmask(33)).toThrow(RangeError);
  });

  it('parses CIDR or address + netmask', () => {
    expect(parseCidr('10.0.0.1/8')).toEqual({ address: '10.0.0.1', prefix: 8 });
    expect(parseCidr('192.168.1.1', '255.255.255.0')).toEqual({ address: '192.168.1.1', prefix: 24 });
    expect(parseCidr('192.168.1.1')).toEqual({ address: '192.168.1.1', prefix: 32 });
    expect(parseCidr('192.168.1.1/33')).toBeNull();
  });

  it('tests subnet membership', () => {
    expect(inSubnet('192.168.1.77', '192.168.1.0', 24)).toBe(true);
    expect(inSubnet('192.168.2.1', '192.168.1.0', 24)).toBe(false);
    expect(inSubnet('8.8.8.8', '0.0.0.0', 0)).toBe(true);
  });
});

describe('subnet arithmetic', () => {
  it('computes network address, host offsets and back', () => {
    expect(networkAddress('10.0.1.7', 24)).toBe('10.0.1.0');
    expect(networkAddress('10.0.1.7', 0)).toBe('0.0.0.0');
    expect(hostAt('192.168.1.1', 24, 100)).toBe('192.168.1.100');
    expect(hostAt('192.168.0.1', 23, 300)).toBe('192.168.1.44');
    expect(hostOffset('192.168.1.150', '192.168.1.1', 24)).toBe(150);
    expect(hostOffset('192.168.2.1', '192.168.1.1', 24)).toBeNull();
  });
});

describe('ipv4Scope', () => {
  it('tells carrier-grade NAT, private and public addresses apart', () => {
    expect(ipv4Scope('100.64.0.1')).toBe('cgnat');
    expect(ipv4Scope('100.127.255.254')).toBe('cgnat');
    expect(ipv4Scope('100.128.0.1')).toBe('public');
    expect(ipv4Scope('192.168.0.127')).toBe('private');
    expect(ipv4Scope('10.20.30.40')).toBe('private');
    expect(ipv4Scope('172.31.0.1')).toBe('private');
    expect(ipv4Scope('172.32.0.1')).toBe('public');
    expect(ipv4Scope('169.254.1.1')).toBe('private');
    expect(ipv4Scope('81.2.69.160')).toBe('public');
    expect(ipv4Scope('fe80::1')).toBeNull();
  });
});

describe('isPrivateRange', () => {
  it('knows ranges that are never on the internet', () => {
    for (const r of ['10.14.0.2/32', '10.0.0.0/8', '172.16.5.0/24', '192.168.1.7', '100.64.0.0/10', '169.254.1.1/32', 'fd14::2/128', 'fc00::/7', 'fe80::1/64']) {
      expect(isPrivateRange(r), r).toBe(true);
    }
  });

  it('counts anything wider, public or unreadable as not private', () => {
    for (const r of ['0.0.0.0/0', '0.0.0.0/1', '128.0.0.0/1', '10.0.0.0/7', '192.168.0.0/15', '203.0.113.4/32', '::/0', '2000::/3', 'fc00::/6', '2001:db8::1/128', '10.0.0.0/x', 'vpn.example.net', '', '10.0.0.0/8/0', '10.0.0.0/8.5', '10.0.0.0/0x10', '10.0.0.0/1e1', '10.0.0.0/33', '1fd00::/64', 'fd00:1', 'fd00::1::2', 'fd00::/129']) {
      expect(isPrivateRange(r), r).toBe(false);
    }
  });
});

describe('IPv6 helpers', () => {
  it('validates and parses IPv6 addresses', () => {
    expect(isIPv6('::1')).toBe(true);
    expect(parseIPv6('::')).toBe(0n);
    expect(parseIPv6('::1')).toBe(1n);
    expect(parseIPv6('fe80::1')).toBe((0xfe80n << 112n) | 1n);
    expect(isIPv6('::ffff:192.0.2.1')).toBe(true);
    expect(parseIPv6('::ffff:192.0.2.1')).toBe(0xffffc0000201n);
    for (const bad of [':::::', 'fd00:1', 'fd00::1::2', '1fd00::', '192.168.1.1', ':']) {
      expect(isIPv6(bad), bad).toBe(false);
    }
  });

  it('parses IPv6 CIDRs and checks subnet membership', () => {
    expect(parseIPv6Cidr('fd00::1/64')).toEqual({ address: 'fd00::1', prefix: 64 });
    expect(parseIPv6Cidr('fe80::1')).toEqual({ address: 'fe80::1', prefix: 128 });
    expect(parseIPv6Cidr('fd00::/129')).toBeNull();
    expect(parseIPv6Cidr('fd00::/64/8')).toBeNull();
    expect(inSubnet6('fd12:3456::1', 'fc00::', 7)).toBe(true);
    expect(inSubnet6('fe80::1', 'fc00::', 7)).toBe(false);
    expect(inSubnet6('2001:db8::1', '::', 0)).toBe(true);
  });
});

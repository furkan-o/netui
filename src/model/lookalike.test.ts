import { describe, expect, it } from 'vitest';
import type { Neighbor } from './rf';
import { lookAlikes, sameRadio } from './lookalike';

const n = (bssid: string, ssid: string, security = 'WPA2', extra: Partial<Neighbor> = {}): Neighbor => ({
  bssid,
  ssid,
  band: '5g',
  channel: 36,
  mhz: 5180,
  width: 80,
  center: 5210,
  signal: -60,
  security,
  mesh: false,
  radio: 'phy1-ap0',
  ...extra,
});
const ours = [{ ssid: 'Home', security: 'sae-mixed' as const }];

describe('look-alike WiFi', () => {
  it('knows the extra BSSIDs of one radio', () => {
    expect(sameRadio('94:83:c4:a0:00:10', '96:83:c4:a0:00:12')).toBe(true);
    expect(sameRadio('94:83:c4:a0:00:10', '94:83:c4:a0:01:10')).toBe(false);
    expect(sameRadio('94:83:c4:a0:00:10', '94:83:c4:a0:00:40')).toBe(false);
  });

  it('flags our name from a radio that is not ours, open first', () => {
    const found = lookAlikes(
      [n('94:83:c4:a0:00:11', 'Home'), n('02:11:22:33:44:55', 'Home', 'WPA2'), n('0a:11:22:33:44:66', 'Home', 'Open'), n('02:00:00:00:00:01', 'Neighbor')],
      ours,
      ['94:83:c4:a0:00:10'],
    );
    expect(found.map((f) => [f.neighbor.bssid, f.weaker])).toEqual([
      ['0a:11:22:33:44:66', true],
      ['02:11:22:33:44:55', false],
    ]);
  });

  it('lists a copy once when two of our radios hear it', () => {
    const twice = [n('02:11:22:33:44:55', 'Home'), n('02:11:22:33:44:55', 'Home', 'WPA2', { radio: 'phy0-ap0' })];
    expect(lookAlikes(twice, ours, [])).toHaveLength(1);
  });

  it('leaves out mesh nodes and what was marked as ours', () => {
    expect(lookAlikes([n('02:11:22:33:44:55', 'Home', 'WPA3', { mesh: true })], ours, [])).toEqual([]);
    expect(lookAlikes([n('02:11:22:33:44:55', 'Home')], ours, [], ['02:11:22:33:44:55'])).toEqual([]);
  });
});

// The firewall takes the first rule that matches, in config order, and new
// rules land last. A share (model/sharing.ts) is a rule too: a block made
// after it would never be reached, and look active while doing nothing. So
// blocks win over shares: when a rule that blocks is added, turned on or
// changed, the shares ahead of it are written again after it, word for word
// (deleted and added under the same names; there is no reorder in the ops).
// In the initial bundle (Clients blocks devices): keep it small.

import type { UciConfig, UciValue } from '../api/types';
import { sectionsOfType, type UciOp } from '../api/uci';

export const SHARE_SECTION = /^netui_share_(cast|print|files|all)_\d+$/;
const VPN_PASS_ORDER = ['netui_vpnclient_pass', 'netui_vpnclient_pass4', 'netui_vpnclient_pass6', 'netui_vpnclient_nov6', 'netui_vpnclient_kill', 'netui_vpnclient_kill_ip'];
const VPN_PASS_SECTION = /^netui_vpnclient_pass(4|6)?$/;

/**
 * Ops that put the shares (and VPN skip ACCEPT rules, keeping nov6/kill behind
 * them) after a blocking rule: `section`, or a new one (added last) when
 * undefined. They go after the ops that make the rule.
 */
export function sharesAfterOps(fw: UciConfig, section?: string): UciOp[] {
  const at = section === undefined ? Infinity : (fw[section]?.['.index'] ?? Infinity);
  const rules = sectionsOfType(fw, 'rule');
  const shares = rules.filter((s) => SHARE_SECTION.test(s['.name']) && s['.index'] < at);
  const hasEarlyVpnPass = rules.some((s) => VPN_PASS_SECTION.test(s['.name']) && s['.index'] < at);
  const vpnMove = hasEarlyVpnPass
    ? VPN_PASS_ORDER.map((name) => fw[name]).filter((s): s is NonNullable<typeof s> => !!s && s['.type'] === 'rule')
    : [];
  const rewrite = (s: (typeof rules)[number]): UciOp[] => {
    const values = Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('.'))) as Record<string, UciValue>;
    return [
      { op: 'delete', config: 'firewall', section: s['.name'] },
      { op: 'add', config: 'firewall', type: 'rule', name: s['.name'], values },
    ];
  };
  return [...vpnMove.flatMap(rewrite), ...shares.flatMap(rewrite)];
}

/** Whether these ops write shares again behind a block, for the review's summary. */
export const movesShares = (ops: UciOp[]) => ops.some((o) => o.op === 'delete' && SHARE_SECTION.test(o.section));

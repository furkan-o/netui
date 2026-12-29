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

/**
 * Ops that put the shares after a blocking rule: `section`, or a new one
 * (added last) when undefined. They go after the ops that make the rule.
 */
export function sharesAfterOps(fw: UciConfig, section?: string): UciOp[] {
  const at = section === undefined ? Infinity : (fw[section]?.['.index'] ?? Infinity);
  return sectionsOfType(fw, 'rule')
    .filter((s) => SHARE_SECTION.test(s['.name']) && s['.index'] < at)
    .flatMap((s): UciOp[] => {
      const values = Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('.'))) as Record<string, UciValue>;
      return [
        { op: 'delete', config: 'firewall', section: s['.name'] },
        { op: 'add', config: 'firewall', type: 'rule', name: s['.name'], values },
      ];
    });
}

/** Whether these ops write shares again behind a block, for the review's summary. */
export const movesShares = (ops: UciOp[]) => ops.some((o) => o.op === 'delete' && SHARE_SECTION.test(o.section));

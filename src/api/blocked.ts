// netui.traffic blocked: what the firewall refused, when counting is on
// (model/blocked.ts). Changes slowly; a minute is fresh enough.
import { useQuery } from '@tanstack/react-query';
import { read } from './ubus';
import type { BlockedReply } from '../model/blocked';

export const blockedKey = ['netui.traffic', 'blocked'] as const;

/** No data (and an error) on a router whose netui predates counting: the card leaves it out. */
export const useBlocked = (enabled = true) =>
  useQuery({
    queryKey: blockedKey,
    enabled,
    retry: false,
    refetchInterval: 60_000,
    queryFn: () => read<BlockedReply>('netui.traffic', 'blocked'),
  });

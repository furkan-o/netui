import { Link } from 'wouter-preact';
import { useClients } from '../../model/hooks';
import { normalizeApproval, waitingDevices } from '../../model/approval';
import { displayName } from '../../model/clients';
import { Banner } from '../../components/ui';

/** New devices waiting for approval, as one line on the dashboard. Loaded on demand. */
export function ApprovalBanner() {
  const { clients, firewall } = useClients();
  const waiting = waitingDevices(clients, normalizeApproval(firewall.data));
  if (!waiting.length) return null;
  return (
    <div class="lg:col-span-3">
      <Banner
        tone="warn"
        role="status"
        actions={
          <Link
            href="/settings/security/approval"
            class="inline-flex h-8 items-center rounded-md border border-transparent bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-hover"
          >
            Review
          </Link>
        }
      >
        {waiting.length === 1
          ? `${displayName(waiting[0]!)} is new and waits for approval.`
          : `${waiting.length} new devices wait for approval.`}
      </Banner>
    </div>
  );
}

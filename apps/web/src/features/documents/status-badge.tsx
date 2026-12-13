import type { DocumentStatus } from '@doclens/contracts';
import { cn } from '@/components/ui/cn';
import { Spinner } from '@/components/ui/spinner';
import { STATUS_LABEL } from './format';

const tone: Record<DocumentStatus, string> = {
  ready: 'bg-ready-soft text-ready',
  processing: 'bg-progress-soft text-progress',
  replacing: 'bg-progress-soft text-progress',
  failed: 'bg-danger-soft text-danger',
  replace_failed: 'bg-danger-soft text-danger',
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const busy = status === 'processing' || status === 'replacing';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
        tone[status],
      )}
    >
      {busy ? <Spinner className="size-3" /> : null}
      {STATUS_LABEL[status]}
    </span>
  );
}

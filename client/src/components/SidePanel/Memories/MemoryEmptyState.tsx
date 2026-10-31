import { Brain, TriangleAlert } from 'lucide-react';
import { Button, EmptyState } from '@librechat/client';
import { useLocalize } from '~/hooks';

interface MemoryEmptyStateProps {
  isError?: boolean;
  isFiltered?: boolean;
  onRetry?: () => void;
}

export default function MemoryEmptyState({
  isError = false,
  isFiltered = false,
  onRetry,
}: MemoryEmptyStateProps) {
  const localize = useLocalize();

  if (isError) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title={localize('com_ui_memories_read_error')}
        action={
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {localize('com_ui_retry')}
          </Button>
        }
      />
    );
  }

  if (isFiltered) {
    return <EmptyState icon={Brain} description={localize('com_ui_no_memories_match')} />;
  }

  return (
    <EmptyState
      icon={Brain}
      title={localize('com_ui_no_memories_title')}
      description={localize('com_ui_no_memories')}
    />
  );
}

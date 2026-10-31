import type { TUserMemory } from 'librechat-data-provider';
import MemoryEmptyState from './MemoryEmptyState';
import { getMemoryListKey } from './address';
import MemoryCard from './MemoryCard';
import { useLocalize } from '~/hooks';

interface MemoryListProps {
  memories: TUserMemory[];
  hasUpdateAccess: boolean;
  isError?: boolean;
  isFiltered?: boolean;
  onRetry?: () => void;
}

export default function MemoryList({
  memories,
  hasUpdateAccess,
  isError = false,
  isFiltered = false,
  onRetry,
}: MemoryListProps) {
  const localize = useLocalize();

  if (isError || memories.length === 0) {
    return <MemoryEmptyState isError={isError} isFiltered={isFiltered} onRetry={onRetry} />;
  }

  return (
    <div className="space-y-2" role="list" aria-label={localize('com_ui_memories')}>
      {memories.map((memory) => (
        <div key={getMemoryListKey(memory)} role="listitem">
          <MemoryCard memory={memory} hasUpdateAccess={hasUpdateAccess} />
        </div>
      ))}
    </div>
  );
}

import { notebookDailyLogScheduleSchema } from 'librechat-data-provider';
import type { TNotebookDailyLogScheduleConfig } from 'librechat-data-provider';
import type { NotebookDailyScheduler, NotebookDailySchedulerDependencies } from './scheduler';
import type { LeafNativeNamespaceAuthority } from '../leaf/login/namespace';
import { createNotebookDailyRunDay, startNotebookDailyScheduler } from './scheduler';

export function createNotebookDailyRuntime(
  config: Partial<TNotebookDailyLogScheduleConfig> | null | undefined,
  authority: LeafNativeNamespaceAuthority,
  deps: Omit<NotebookDailySchedulerDependencies, 'resolveNativeDataScope'>,
): NotebookDailyScheduler {
  if (!authority || typeof authority.resolve !== 'function') {
    throw new Error('NOTEBOOK_NATIVE_AUTHORITY_REQUIRED');
  }
  const schedule = notebookDailyLogScheduleSchema.parse(config ?? {});
  const runDay = createNotebookDailyRunDay(schedule, {
    ...deps,
    resolveNativeDataScope: (principal) => authority.resolve(principal),
  });
  return startNotebookDailyScheduler({ config: schedule, runDay });
}

import { useEffect, useSyncExternalStore } from 'react';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { Button, OGDialog, OGDialogTemplate } from '@librechat/client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import { isLeafSessionCurrent, subscribeLeafSession } from '~/data-provider/Leaf/session';
import { useLocalize } from '~/hooks';

export default function EmailProjects({
  session,
  onSelect,
  onClose,
}: {
  session: LeafSessionLifetime;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const active = useSyncExternalStore(subscribeLeafSession, () => isLeafSessionCurrent(session));
  useEffect(() => {
    const clear = () => {
      const queryKey = [QueryKeys.projects, 'email-picker', session.accountId, session.generation];
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    };
    if (!active) clear();
    return clear;
  }, [active, queryClient, session.accountId, session.generation]);
  const projects = useInfiniteQuery({
    queryKey: [QueryKeys.projects, 'email-picker', session.accountId, session.generation],
    queryFn: async ({ pageParam }) => {
      if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
      const result = await dataService.listProjects({
        sortBy: 'name',
        sortDirection: 'asc',
        cursor: pageParam,
      });
      if (!isLeafSessionCurrent(session)) throw new Error('EMAIL_SESSION_RETIRED');
      return result;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: active,
    cacheTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!active) return null;
  const rows = projects.data?.pages.flatMap((page) => page.projects) ?? [];
  return (
    <OGDialog open onOpenChange={(open) => !open && onClose()}>
      <OGDialogTemplate
        showCancelButton={false}
        title={localize('com_ui_select_project')}
        description={localize('com_ui_email_project_required')}
        className="w-11/12 max-w-md"
        main={
          <div className="max-h-80 overflow-y-auto">
            {projects.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
            {!projects.isLoading && projects.isError && (
              <div role="alert">
                <p>{localize('com_ui_projects_load_error')}</p>
                <Button variant="outline" onClick={() => projects.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {!projects.isLoading && !projects.isError && (
              <>
                {rows.length === 0 && <p>{localize('com_ui_email_project_empty')}</p>}
                <ul className="space-y-1">
                  {rows.map((project) => (
                    <li key={project._id}>
                      <Button
                        variant="ghost"
                        className="w-full justify-start"
                        onClick={() => {
                          if (isLeafSessionCurrent(session)) onSelect(project._id);
                        }}
                      >
                        <span className="truncate">{project.name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
                {projects.hasNextPage && (
                  <Button
                    variant="outline"
                    disabled={projects.isFetchingNextPage}
                    onClick={() => projects.fetchNextPage()}
                  >
                    {localize('com_ui_load_more')}
                  </Button>
                )}
              </>
            )}
          </div>
        }
        buttons={
          <Button variant="outline" onClick={onClose}>
            {localize('com_ui_cancel')}
          </Button>
        }
      />
    </OGDialog>
  );
}

import { useState } from 'react';
import { Button, Input } from '@librechat/client';
import type { WorkspaceSettings } from 'librechat-data-provider';
import { useWorkspaceSettings, useWorkspaceWindows } from '~/data-provider/Workspace/hooks';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useLocalize from '~/hooks/useLocalize';
import Window from './Window';
import Setup from './Setup';

export default function Workspace() {
  const localize = useLocalize();
  const settings = useWorkspaceSettings();
  return (
    <main className="bg-surface-primary text-text-primary h-full flex-1 overflow-y-auto p-4 md:p-8">
      <header className="mb-6 flex items-center gap-3">
        <OpenSidebar testId="workspace-open-sidebar" />
        <h1 className="text-2xl font-semibold">{localize('com_ui_workspace_title')}</h1>
      </header>
      {settings.isLoading && <p role="status">{localize('com_ui_workspace_loading')}</p>}
      {settings.isError && (
        <div role="alert">
          <p>{localize('com_ui_workspace_settings_error')}</p>
          <Button
            variant="outline"
            disabled={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            {localize('com_ui_workspace_retry')}
          </Button>
        </div>
      )}
      {settings.data?.enabled === false && (
        <p role="status">{localize('com_ui_workspace_disabled')}</p>
      )}
      {settings.data?.enabled && (
        <>
          {settings.data.masterAgentConfigured && (
            <p role="status">{localize('com_ui_workspace_master_ready')}</p>
          )}
          {!settings.data.masterAgentConfigured && <Setup />}
          <Windows settings={settings.data} />
        </>
      )}
    </main>
  );
}

function Windows({ settings }: { settings: WorkspaceSettings }) {
  const localize = useLocalize();
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const windows = useWorkspaceWindows(search);
  return (
    <>
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(draft.trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="workspace-search" className="mb-1 block">
            {localize('com_ui_workspace_search')}
          </label>
          <Input
            id="workspace-search"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <Button type="submit">{localize('com_ui_workspace_search')}</Button>
      </form>
      {windows.isLoading && <p role="status">{localize('com_ui_workspace_loading')}</p>}
      {windows.isError && (
        <div role="alert">
          <p>{localize('com_ui_workspace_list_error')}</p>
          <Button
            variant="outline"
            disabled={windows.isFetching}
            onClick={() => void windows.refetch()}
          >
            {localize('com_ui_workspace_retry')}
          </Button>
        </div>
      )}
      {windows.data && (
        <>
          {!windows.isError && windows.data.pages.every((page) => page.items.length === 0) && (
            <p role="status">{localize('com_ui_workspace_empty')}</p>
          )}
          <ul>
            {windows.data.pages
              .flatMap((page) => page.items)
              .map((item) => (
                <Window
                  key={item.conversationId}
                  window={item}
                  maxDescriptionLength={settings.maxDescriptionLength}
                  maxDispatchLength={settings.maxDispatchLength}
                  masterAgentConfigured={settings.masterAgentConfigured}
                />
              ))}
          </ul>
        </>
      )}
      {windows.isFetchingNextPage && <p role="status">{localize('com_ui_workspace_loading')}</p>}
      {windows.hasNextPage && (
        <Button
          variant="outline"
          disabled={windows.isFetching}
          onClick={() => void windows.fetchNextPage()}
        >
          {localize('com_ui_workspace_more')}
        </Button>
      )}
    </>
  );
}

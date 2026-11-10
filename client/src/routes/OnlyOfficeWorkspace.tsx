import { useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@librechat/client';
import { useSearchParams, Navigate } from 'react-router-dom';
import OnlyOfficeEditor from '~/components/Chat/Messages/Content/OnlyOfficeEditor';
import { AuthPending, useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

export default function OnlyOfficeWorkspace() {
  const [params] = useSearchParams();
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const fileId = params.get('fileId') ?? '';
  const conversationId = params.get('conversationId') ?? '';
  const fileName = params.get('fileName') ?? '';
  const validRequest = useMemo(
    () =>
      fileId.length > 0 &&
      fileId.length <= 256 &&
      conversationId.length > 0 &&
      conversationId.length <= 256 &&
      fileName.length > 0 &&
      fileName.length <= 255,
    [conversationId, fileId, fileName],
  );

  if (!isAuthenticated) {
    return <AuthPending />;
  }
  if (!validRequest || !user?.id) {
    return <Navigate to="/c/new" replace />;
  }

  return (
    <main className="bg-surface-primary text-text-primary flex h-screen min-h-0 flex-col">
      <header className="border-border-light flex h-12 shrink-0 items-center justify-between border-b px-4">
        <span className="text-text-primary text-sm font-semibold tracking-[0.12em]">LEAF</span>
        <div className="flex shrink-0 items-center gap-2">
          {mode === 'view' && (
            <Button
              type="button"
              onClick={() => setMode('edit')}
              aria-label={localize('com_ui_onlyoffice_edit')}
            >
              <Pencil className="mr-2 size-4" aria-hidden="true" />
              {localize('com_ui_onlyoffice_edit')}
            </Button>
          )}
        </div>
      </header>
      <section className="flex min-h-0 flex-1" aria-label={localize('com_ui_onlyoffice_workspace')}>
        <OnlyOfficeEditor
          key={`${fileId}:${mode}`}
          fileId={fileId}
          conversationId={conversationId}
          fileName={fileName}
          mode={mode}
        />
      </section>
    </main>
  );
}

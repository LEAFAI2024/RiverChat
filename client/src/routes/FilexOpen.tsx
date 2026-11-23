import { Alert, Button } from '@librechat/client';
import { parseFilexOpenUrl } from 'librechat-data-provider';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthPending, useAuthContext } from '~/hooks/AuthContext';
import Preview from '~/components/Leaf/Filex/Preview';
import { useLocalize } from '~/hooks';

const officeFile = /\.(docx|xlsx|pptx|pdf|csv)$/i;

export default function FilexOpen() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const target = parseFilexOpenUrl(`/files/open?${params.toString()}`);

  if (!isAuthenticated) return <AuthPending />;
  if (!user?.id) return <Navigate to="/c/new" replace />;
  if (!target) {
    return (
      <main className="bg-surface-primary text-text-primary flex h-screen min-h-0 flex-col p-4">
        <Alert variant="error">{localize('com_ui_filex_open_invalid')}</Alert>
        <Button
          type="button"
          variant="outline"
          className="mt-3 self-start"
          onClick={() => navigate('/c/new', { replace: true })}
        >
          {localize('com_ui_filex_back_to_chat')}
        </Button>
      </main>
    );
  }

  if (target.directory) {
    const folderParams = new URLSearchParams({
      projectId: target.projectId,
      resourceId: target.resourceId,
      path: target.path,
    });
    return <Navigate to={`/files?${folderParams.toString()}`} replace />;
  }

  if (officeFile.test(target.fileName) || officeFile.test(target.path)) {
    const officeParams = new URLSearchParams({
      sourceKind: 'filex',
      projectId: target.projectId,
      resourceId: target.resourceId,
      path: target.path,
      fileName: target.fileName,
    });
    return <Navigate to={`/office-preview?${officeParams.toString()}`} replace />;
  }

  return (
    <Preview
      fullPage
      selection={{
        userId: user.id,
        projectId: target.projectId,
        resourceId: target.resourceId,
        path: target.path,
        name: target.fileName,
      }}
      onClose={() => navigate('/c/new', { replace: true })}
    />
  );
}

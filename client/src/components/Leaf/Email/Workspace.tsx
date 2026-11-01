import { useEffect, useState } from 'react';
import { Button } from '@librechat/client';
import { PermissionTypes, roundcubeUrlSchema } from 'librechat-data-provider';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';

function makeLogoutUrl(value: string): string {
  const url = new URL(value);
  url.searchParams.set('_task', 'logout');
  return url.toString();
}

type FrameState = {
  owner: string;
  revision: number;
};

export default function EmailWorkspace() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { data, isLoading, isError } = useGetStartupConfig();
  const url = data?.interface?.roundcubeUrl;
  const userId = user?.id;
  const [frameState, setFrameState] = useState<FrameState | null>(null);

  useEffect(() => {
    if (!userId || !url || !roundcubeUrlSchema.safeParse(url).success) {
      setFrameState(null);
      return;
    }

    setFrameState({ owner: userId, revision: 0 });
  }, [url, userId]);

  function switchEmailAccount() {
    if (!userId || !url || !roundcubeUrlSchema.safeParse(url).success) {
      return;
    }
    setFrameState((current) =>
      current?.owner === userId ? { owner: userId, revision: current.revision + 1 } : current,
    );
  }

  let content;
  if (isLoading) {
    content = (
      <p className="p-4" role="status">
        {localize('com_ui_loading')}
      </p>
    );
  } else if (isError) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_config_failed')}
      </p>
    );
  } else if (!url) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_not_configured')}
      </p>
    );
  } else if (!roundcubeUrlSchema.safeParse(url).success) {
    content = (
      <p className="p-4" role="alert">
        {localize('com_ui_email_invalid_config')}
      </p>
    );
  } else {
    const currentFrame = frameState?.owner === userId ? frameState : null;
    content = userId ? (
      currentFrame && (
        <iframe
          key={currentFrame.revision}
          className="min-h-0 w-full flex-1 border-0"
          title={localize('com_ui_email_title')}
          src={makeLogoutUrl(url)}
        />
      )
    ) : (
      <p className="p-4" role="alert">
        {localize('com_ui_email_user_unavailable')}
      </p>
    );
  }

  return (
    <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL}>
      <main className="flex h-full min-h-0 flex-col">
        <header className="border-border-light flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2">
          <h1 className="text-lg font-semibold">{localize('com_ui_email_title')}</h1>
          {url && roundcubeUrlSchema.safeParse(url).success && userId && (
            <Button type="button" variant="outline" size="sm" onClick={switchEmailAccount}>
              {localize('com_ui_email_switch_account')}
            </Button>
          )}
        </header>
        {content}
      </main>
    </FeatureAccess>
  );
}

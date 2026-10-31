import { PermissionTypes, roundcubeUrlSchema } from 'librechat-data-provider';
import FeatureAccess from '~/components/Leaf/FeatureAccess';
import { useGetStartupConfig } from '~/data-provider';
import useLocalize from '~/hooks/useLocalize';

export default function EmailWorkspace() {
  const localize = useLocalize();
  const { data, isLoading, isError } = useGetStartupConfig();
  const url = data?.interface?.roundcubeUrl;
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
    content = (
      <iframe
        className="min-h-0 w-full flex-1 border-0"
        title={localize('com_ui_email_title')}
        src={url}
      />
    );
  }

  return (
    <FeatureAccess permissionType={PermissionTypes.LEAF_EMAIL}>
      <main className="flex h-full min-h-0 flex-col">
        <h1 className="border-border-light border-b px-4 py-3 text-lg font-semibold">
          {localize('com_ui_email_title')}
        </h1>
        {content}
      </main>
    </FeatureAccess>
  );
}

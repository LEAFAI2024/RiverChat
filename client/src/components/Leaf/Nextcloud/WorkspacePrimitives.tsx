import { ArrowLeft, Mail } from 'lucide-react';
import { Alert, Button } from '@librechat/client';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

export type WorkspaceConnection = {
  connectionMessage: TranslationKeys;
  connectionVariant: 'error' | 'warning';
};

export function WorkspaceHeader({
  title,
  icon: Icon,
  localize,
  compact = false,
  onBack,
}: {
  title: TranslationKeys;
  icon: typeof Mail;
  localize: ReturnType<typeof useLocalize>;
  compact?: boolean;
  onBack?: () => void;
}) {
  return (
    <header
      className={`border-border-light flex shrink-0 items-center justify-between border-b ${compact ? 'gap-3 px-4 py-2' : 'gap-4 px-6 py-4'}`}
    >
      <div className={`flex min-w-0 items-center ${compact ? 'gap-2' : 'gap-3'}`}>
        {onBack && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 sm:hidden"
            aria-label={localize('com_ui_back')}
            onClick={onBack}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>{localize('com_ui_back')}</span>
          </Button>
        )}
        <Icon className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
        <h1 className={`truncate font-semibold ${compact ? 'text-lg' : 'text-xl'}`}>
          {localize(title)}
        </h1>
      </div>
      <span className="text-text-secondary hidden text-sm sm:inline">
        {localize('com_ui_nextcloud_native_label')}
      </span>
    </header>
  );
}

export function ConnectionNotice({
  message,
  variant,
}: {
  message: TranslationKeys;
  variant: 'error' | 'warning';
}) {
  const localize = useLocalize();
  return (
    <Alert variant={variant} className="shrink-0">
      <div className="flex flex-col gap-1">
        <span className="font-medium">{localize('com_ui_nextcloud_data_not_connected')}</span>
        <span>{localize(message)}</span>
      </div>
    </Alert>
  );
}

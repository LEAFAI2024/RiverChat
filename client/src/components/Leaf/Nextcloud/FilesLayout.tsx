import { Button } from '@librechat/client';
import { Files, Search, Upload } from 'lucide-react';
import type { TranslationKeys } from '~/hooks';
import { ConnectionNotice } from './WorkspacePrimitives';
import { useLocalize } from '~/hooks';

export default function FilesLayout({
  connectionMessage,
  connectionVariant,
}: {
  connectionMessage: TranslationKeys;
  connectionVariant: 'error' | 'warning';
}) {
  const localize = useLocalize();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex flex-wrap items-center gap-3 border-b px-6 py-3">
        <div className="relative min-w-48 flex-1 sm:max-w-md">
          <Search
            className="text-text-secondary absolute left-3 top-1/2 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            aria-label={localize('com_ui_nextcloud_search_files')}
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary focus:border-border-heavy h-10 w-full rounded-lg border pl-9 pr-3 outline-none"
            disabled
            placeholder={localize('com_ui_nextcloud_search_files')}
          />
        </div>
        <Button variant="outline" size="sm" disabled>
          <Upload className="mr-2 size-4" aria-hidden="true" />
          {localize('com_ui_nextcloud_upload')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="text-text-secondary mb-4 flex items-center gap-2 text-sm">
          <Files className="size-4" aria-hidden="true" />
          <span>{localize('com_ui_nextcloud_files_root')}</span>
        </div>
        <div className="border-border-light overflow-hidden rounded-xl border">
          <table className="w-full border-collapse text-left">
            <thead className="bg-surface-secondary text-text-secondary text-sm font-medium">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {localize('com_ui_nextcloud_file_name')}
                </th>
                <th scope="col" className="hidden px-4 py-3 sm:table-cell">
                  {localize('com_ui_nextcloud_file_modified')}
                </th>
                <th scope="col" className="hidden px-4 py-3 sm:table-cell">
                  {localize('com_ui_nextcloud_file_size')}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={3} className="h-64 px-6 py-6 text-center">
                  <div className="flex flex-col items-center justify-center gap-3">
                    <div className="bg-surface-secondary flex size-12 items-center justify-center rounded-full">
                      <Files className="text-text-secondary size-6" aria-hidden="true" />
                    </div>
                    <p className="font-medium">{localize('com_ui_nextcloud_files_empty')}</p>
                    <p className="text-text-secondary max-w-md text-sm">
                      {localize('com_ui_nextcloud_empty_data_explanation')}
                    </p>
                    <div className="w-full max-w-xl pt-2">
                      <ConnectionNotice message={connectionMessage} variant={connectionVariant} />
                    </div>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

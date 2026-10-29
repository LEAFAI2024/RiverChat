import { useState } from 'react';
import { Button } from '@librechat/client';
import { Archive, Inbox, Mail, Plus, Search, Send, Star, Trash2 } from 'lucide-react';
import type { TranslationKeys } from '~/hooks';
import { ConnectionNotice } from './WorkspacePrimitives';
import PersonalEmailPanel from './PersonalEmailPanel';
import { useLocalize } from '~/hooks';

const emailFolders = [
  { key: 'com_ui_nextcloud_folder_inbox', icon: Inbox },
  { key: 'com_ui_nextcloud_folder_starred', icon: Star },
  { key: 'com_ui_nextcloud_folder_sent', icon: Send },
  { key: 'com_ui_nextcloud_folder_archive', icon: Archive },
  { key: 'com_ui_nextcloud_folder_trash', icon: Trash2 },
] as const;
type EmailFolderKey = (typeof emailFolders)[number]['key'];

export default function EmailLayout({
  connectionMessage,
  connectionVariant,
  userId,
}: {
  connectionMessage: TranslationKeys;
  connectionVariant: 'error' | 'warning';
  userId?: string;
}) {
  const localize = useLocalize();
  const [selectedFolder, setSelectedFolder] = useState<EmailFolderKey>(emailFolders[0].key);
  const activeFolder =
    emailFolders.find((folder) => folder.key === selectedFolder) ?? emailFolders[0];
  const ActiveFolderIcon = activeFolder.icon;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3">
        <div className="relative min-w-48 flex-1 sm:max-w-md">
          <Search
            className="text-text-secondary absolute top-1/2 left-3 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            aria-label={localize('com_ui_nextcloud_search_email')}
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary focus:border-border-heavy h-10 w-full rounded-lg border pr-3 pl-9 outline-none"
            disabled
            placeholder={localize('com_ui_nextcloud_search_email')}
          />
        </div>
        <Button variant="outline" size="sm" disabled>
          <Plus className="mr-2 size-4" aria-hidden="true" />
          {localize('com_ui_nextcloud_compose')}
        </Button>
      </div>
      {userId ? (
        <PersonalEmailPanel key={userId} userId={userId} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav
            aria-label={localize('com_ui_nextcloud_email_folders')}
            className="border-border-light hidden w-56 shrink-0 border-r p-3 md:block"
          >
            <p className="text-text-secondary px-3 py-2 text-xs font-semibold tracking-wide uppercase">
              {localize('com_ui_nextcloud_email_folders')}
            </p>
            <div className="flex flex-col gap-1">
              {emailFolders.map(({ key, icon: FolderIcon }) => (
                <button
                  key={key}
                  type="button"
                  aria-current={selectedFolder === key ? 'page' : undefined}
                  onClick={() => setSelectedFolder(key)}
                  className={`focus-visible:ring-text-primary flex items-center gap-3 rounded-lg px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:outline-hidden ${
                    selectedFolder === key
                      ? 'bg-surface-secondary text-text-primary font-medium'
                      : 'text-text-secondary hover:bg-surface-hover'
                  }`}
                >
                  <FolderIcon className="size-4" aria-hidden="true" />
                  {localize(key)}
                </button>
              ))}
            </div>
          </nav>
          <div className="border-border-light w-full border-b p-3 md:hidden">
            <label
              className="text-text-secondary mb-1 block text-xs font-medium"
              htmlFor="nextcloud-email-folder"
            >
              {localize('com_ui_nextcloud_email_folders')}
            </label>
            <select
              id="nextcloud-email-folder"
              value={selectedFolder}
              onChange={(event) => setSelectedFolder(event.target.value as EmailFolderKey)}
              className="border-border-medium bg-surface-primary text-text-primary focus-visible:ring-text-primary h-10 w-full rounded-lg border px-3 text-sm focus-visible:ring-2 focus-visible:outline-hidden"
            >
              {emailFolders.map(({ key }) => (
                <option key={key} value={key}>
                  {localize(key)}
                </option>
              ))}
            </select>
          </div>
          <section className="flex min-w-0 flex-1 flex-col">
            <div className="border-border-light flex items-center gap-3 border-b px-5 py-3">
              <ActiveFolderIcon className="text-text-secondary size-4" aria-hidden="true" />
              <h2 className="font-medium">{localize(selectedFolder)}</h2>
              <span className="text-text-secondary text-sm">
                {localize('com_ui_nextcloud_no_messages')}
              </span>
            </div>
            <div className="flex min-h-56 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <div className="bg-surface-secondary flex size-12 items-center justify-center rounded-full">
                <Mail className="text-text-secondary size-6" aria-hidden="true" />
              </div>
              <p className="font-medium">{localize('com_ui_nextcloud_mailbox_empty')}</p>
              <p className="text-text-secondary max-w-md text-sm">
                {localize('com_ui_nextcloud_empty_data_explanation')}
              </p>
              <div className="w-full max-w-xl pt-2">
                <ConnectionNotice message={connectionMessage} variant={connectionVariant} />
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

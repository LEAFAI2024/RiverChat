import { useRef, useState, useEffect } from 'react';
import * as Ariakit from '@ariakit/react';
import { Plus, Search, X } from 'lucide-react';
import { DropdownPopup, FileUpload, IconButton, TooltipAnchor } from '@librechat/client';
import type { SelectedReference } from '../../Selection/work';
import { SharePointPickerDialog } from '~/components/SharePoint';
import SearchAndAttachDialog from './SearchAndAttachDialog';
import useAttachItems from '~/hooks/Input/useAttachItems';
import CameraCaptureDialog from './CameraCaptureDialog';
import { isUnifiedUploadMode } from '~/utils';
import { useLocalize } from '~/hooks';

type AttachProps = Parameters<typeof useAttachItems>[0] & {
  index: number;
  disabled: boolean;
  canAttach: boolean;
  dictating: boolean;
  onCancel: () => void;
  onOpened?: () => void;
  onReferencesSelected: (references: SelectedReference[]) => void;
  onTextSelected?: (text: string) => void;
};

const getMainLandmark = () => document.querySelector<HTMLElement>('main');

export default function Attach({
  index,
  disabled,
  canAttach,
  dictating,
  onCancel,
  onOpened,
  onReferencesSelected,
  onTextSelected,
  ...params
}: AttachProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const sharePointTriggerRef = useRef<HTMLElement | null>(null);
  const attach = useAttachItems({
    ...params,
    isUnifiedMode: isUnifiedUploadMode(params.endpointFileConfig, canAttach),
  });
  useEffect(() => {
    if (open) onOpened?.();
  }, [open, onOpened]);
  const label = localize('com_ui_add_or_search');
  const trigger = (
    <TooltipAnchor
      description={label}
      render={
        <Ariakit.MenuButton
          disabled={disabled}
          aria-label={label}
          data-testid="composer-palette-button"
          data-upload-shortcut="true"
          className="hover:bg-surface-composer-hover focus-visible:ring-text-primary size-theme-control rounded-theme-control-round flex items-center justify-center p-1 focus-visible:ring-2 focus-visible:outline-none"
        >
          <Plus className="size-5" aria-hidden="true" />
        </Ariakit.MenuButton>
      }
    />
  );

  return (
    <>
      <FileUpload ref={attach.inputRef} handleFileChange={attach.onFileChange}>
        <DropdownPopup
          menuId={`composer-attach-menu-${index}`}
          isOpen={open}
          setIsOpen={setOpen}
          modal={false}
          portal
          portalElement={getMainLandmark}
          unmountOnHide
          trigger={trigger}
          items={[
            {
              id: 'search-and-attach',
              label: localize('com_ui_leaf_search_attach'),
              icon: <Search className="size-4" aria-hidden="true" />,
              onClick: () => setSearchOpen(true),
            },
            ...(canAttach
              ? attach.entries.map((entry) => ({
                  id: entry.id,
                  label: entry.label,
                  icon: entry.icon,
                  onClick: entry.onSelect,
                  ...(entry.id.startsWith('sharepoint:')
                    ? {
                        hideOnClick: false,
                        ref: sharePointTriggerRef,
                        onClick: (event) => {
                          sharePointTriggerRef.current = event.currentTarget;
                          entry.onSelect();
                        },
                        render: (props) => <button {...props} />,
                      }
                    : {}),
                }))
              : []),
          ]}
        />
      </FileUpload>
      {dictating && (
        <IconButton label={localize('com_ui_cancel')} onClick={onCancel} disabled={disabled}>
          <X className="size-5" aria-hidden="true" />
        </IconButton>
      )}
      <SharePointPickerDialog
        isOpen={attach.isSharePointDialogOpen}
        onOpenChange={attach.setIsSharePointDialogOpen}
        onFilesSelected={attach.onSharePointFilesSelected}
        isDownloading={attach.isProcessing}
        downloadProgress={attach.downloadProgress}
        maxSelectionCount={attach.maxSelectionCount}
      />
      <CameraCaptureDialog
        open={attach.isCameraDialogOpen}
        onOpenChange={attach.setIsCameraDialogOpen}
        onCapture={attach.onCameraPhoto}
      />
      <SearchAndAttachDialog
        onReferencesSelected={onReferencesSelected}
        onTextSelected={onTextSelected}
        open={searchOpen}
        onOpenChange={setSearchOpen}
        conversationId={params.conversationId}
      />
    </>
  );
}

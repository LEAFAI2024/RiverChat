import { useRef, useState, useEffect } from 'react';
import { X } from 'lucide-react';
import * as Ariakit from '@ariakit/react';
import {
  AttachmentIcon,
  DropdownPopup,
  FileUpload,
  IconButton,
  TooltipAnchor,
} from '@librechat/client';
import { SharePointPickerDialog } from '~/components/SharePoint';
import useAttachItems from '~/hooks/Input/useAttachItems';
import { isUnifiedUploadMode } from '~/utils';
import { useLocalize } from '~/hooks';

type AttachProps = Parameters<typeof useAttachItems>[0] & {
  index: number;
  disabled: boolean;
  canAttach: boolean;
  dictating: boolean;
  onCancel: () => void;
  onOpened?: () => void;
};

const getMainLandmark = () => document.querySelector<HTMLElement>('main');

export default function Attach({
  index,
  disabled,
  canAttach,
  dictating,
  onCancel,
  onOpened,
  ...params
}: AttachProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const sharePointTriggerRef = useRef<HTMLElement | null>(null);
  const attach = useAttachItems({
    ...params,
    isUnifiedMode: isUnifiedUploadMode(params.endpointFileConfig, canAttach),
  });
  useEffect(() => {
    if (open) onOpened?.();
  }, [open, onOpened]);
  const label = localize(dictating ? 'com_ui_cancel' : 'com_ui_upload_files');
  const trigger = dictating ? (
    <IconButton label={label} onClick={onCancel} disabled={disabled}>
      <X className="size-5" aria-hidden="true" />
    </IconButton>
  ) : (
    <TooltipAnchor
      description={label}
      render={
        <Ariakit.MenuButton
          disabled={disabled || !canAttach}
          aria-label={label}
          data-testid="composer-palette-button"
          data-upload-shortcut="true"
          className="hover:bg-surface-composer-hover focus-visible:ring-text-primary size-theme-control rounded-theme-control-round flex items-center justify-center p-1 focus-visible:ring-2 focus-visible:outline-none"
        >
          <AttachmentIcon />
        </Ariakit.MenuButton>
      }
    />
  );

  return (
    <>
      <FileUpload ref={attach.inputRef} handleFileChange={attach.onFileChange}>
        {dictating ? (
          trigger
        ) : (
          <DropdownPopup
            menuId={`composer-attach-menu-${index}`}
            isOpen={open}
            setIsOpen={setOpen}
            modal={false}
            portal
            portalElement={getMainLandmark}
            unmountOnHide
            trigger={trigger}
            items={attach.entries.map((entry) => ({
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
            }))}
          />
        )}
      </FileUpload>
      <SharePointPickerDialog
        isOpen={attach.isSharePointDialogOpen}
        onOpenChange={attach.setIsSharePointDialogOpen}
        onFilesSelected={attach.onSharePointFilesSelected}
        isDownloading={attach.isProcessing}
        downloadProgress={attach.downloadProgress}
        maxSelectionCount={attach.maxSelectionCount}
      />
    </>
  );
}

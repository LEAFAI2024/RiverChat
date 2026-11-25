import { useEffect, useId, useRef, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Button, DropdownPopup, Input, Label } from '@librechat/client';
import { AtSign, Camera, Paperclip, Plus, Trash2, X } from 'lucide-react';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import CameraCaptureDialog from '~/components/Chat/Input/Composer/CameraCaptureDialog';
import { useWhatsAppGroupInfo } from '~/data-provider/Leaf/whatsappGroup';
import useLocalize from '~/hooks/useLocalize';
import FilexAttachmentDialog from './FilexAttachmentDialog';

export function ReplyStrip({
  message,
  cancel,
  disabled,
}: {
  message: WhatsAppMessage;
  cancel: () => void;
  disabled: boolean;
}) {
  const localize = useLocalize();
  return (
    <div className="border-border-medium flex min-w-0 items-center gap-2 border-l-2 px-2 py-1">
      <div className="min-w-0 flex-1 text-xs">
        <p className="truncate font-semibold">
          {message.senderName || message.senderId || message.id}
        </p>
        <p className="text-text-secondary truncate">
          {message.text || message.media?.filename || message.media?.caption || message.id}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={localize('com_ui_whatsapp_reply_cancel')}
        disabled={disabled}
        onClick={cancel}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

export function FileStrip({
  file,
  remove,
  disabled,
}: {
  file: File;
  remove: () => void;
  disabled: boolean;
}) {
  const localize = useLocalize();
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    setPreview(undefined);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPreview(reader.result);
    };
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file]);
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1">
      {preview && (
        <img
          src={preview}
          alt={file.name}
          className="rounded-theme-control size-10 shrink-0 object-cover"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-xs" title={file.name}>
        {file.name}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={remove}
        aria-label={localize('com_ui_whatsapp_file_remove')}
        title={localize('com_ui_whatsapp_file_remove')}
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

export function FilePicker({
  select,
  disabled,
  userId,
}: {
  select: (file: File) => void;
  disabled: boolean;
  userId: string;
}) {
  const localize = useLocalize();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [filexOpen, setFilexOpen] = useState(false);
  const label = localize('com_ui_add_or_search');
  const trigger = (
    <Ariakit.MenuButton
      render={<Button variant="ghost" size="icon" disabled={disabled} aria-label={label} />}
    >
      <Plus aria-hidden="true" className="size-4" />
    </Ariakit.MenuButton>
  );
  return (
    <>
      <Label htmlFor={id} className="sr-only">
        {localize('com_ui_whatsapp_file_pick')}
      </Label>
      <Input
        ref={input}
        id={id}
        type="file"
        className="sr-only"
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) select(file);
          event.target.value = '';
        }}
      />
      <DropdownPopup
        menuId={`whatsapp-attach-menu-${id}`}
        isOpen={open}
        setIsOpen={setOpen}
        modal={false}
        portal
        unmountOnHide
        trigger={trigger}
        items={[
          {
            id: 'whatsapp-upload-file',
            label: localize('com_ui_whatsapp_file_pick'),
            icon: <Paperclip className="size-4" aria-hidden="true" />,
            onClick: () => input.current?.click(),
          },
          {
            id: 'whatsapp-filex-file',
            label: localize('com_ui_whatsapp_filex_pick'),
            icon: <Paperclip className="size-4" aria-hidden="true" />,
            onClick: () => setFilexOpen(true),
          },
          {
            id: 'whatsapp-take-photo',
            label: localize('com_files_take_photo'),
            icon: <Camera className="size-4" aria-hidden="true" />,
            onClick: () => setCameraOpen(true),
          },
        ]}
      />
      <CameraCaptureDialog
        open={cameraOpen}
        onOpenChange={setCameraOpen}
        onCapture={(file) => select(file)}
      />
      {filexOpen && (
        <FilexAttachmentDialog
          userId={userId}
          select={(file) => {
            select(file);
            setFilexOpen(false);
          }}
          close={() => setFilexOpen(false)}
        />
      )}
    </>
  );
}

export function MemberSelector({
  userId,
  accountId,
  chatId,
  selected,
  onChange,
  disabled,
}: {
  userId: string;
  accountId: string;
  chatId: string;
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const group = useWhatsAppGroupInfo(userId, accountId, chatId, open || selected.length > 0);
  const participants = group.data?.participants;
  const matches = participants?.filter((member) =>
    `${member.name ?? ''} ${member.id}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        aria-expanded={open}
        aria-label={localize('com_ui_whatsapp_mention_members')}
        onClick={() => setOpen(!open)}
      >
        <AtSign aria-hidden="true" className="size-4" />
      </Button>
      {open && (
        <div
          className="border-border-medium bg-surface-primary rounded-theme-surface absolute bottom-full left-0 z-10 mb-1 w-64 space-y-1 border p-2"
          role="group"
          aria-label={localize('com_ui_whatsapp_mention_members')}
        >
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            aria-label={localize('com_ui_whatsapp_search_members')}
          />
          {group.isLoading && (
            <p role="status" className="text-xs">
              {localize('com_ui_loading')}
            </p>
          )}
          {group.isError && (
            <p role="alert" className="text-xs">
              {localize('com_ui_whatsapp_mentions_unavailable')}
            </p>
          )}
          <div className="max-h-40 overflow-y-auto">
            {matches?.map((member) => (
              <Button
                key={member.id}
                variant="row-action"
                size="sm"
                className="w-full justify-start"
                disabled={disabled || !group.active}
                aria-pressed={selected.includes(member.id)}
                onClick={() =>
                  onChange(
                    selected.includes(member.id)
                      ? selected.filter((id) => id !== member.id)
                      : [...selected, member.id],
                  )
                }
              >
                <span className="min-w-0 truncate">@{member.name || member.id}</span>
              </Button>
            ))}
            {matches?.length === 0 && (
              <p className="text-xs">{localize('com_ui_whatsapp_members_no_results')}</p>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            {localize('com_ui_close')}
          </Button>
        </div>
      )}
    </div>
  );
}

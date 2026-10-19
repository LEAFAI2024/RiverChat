import { useEffect, useId, useRef, useState } from 'react';
import { AtSign, Paperclip, X } from 'lucide-react';
import { Button, Input, Label } from '@librechat/client';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import { useWhatsAppGroupInfo } from '~/data-provider/Leaf/whatsappGroup';
import useLocalize from '~/hooks/useLocalize';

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
          className="size-10 shrink-0 rounded-theme-control object-cover"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-xs" title={file.name}>
        {file.name}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={remove}
        aria-label={localize('com_ui_whatsapp_file_remove')}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

export function FilePicker({
  select,
  disabled,
}: {
  select: (file: File) => void;
  disabled: boolean;
}) {
  const localize = useLocalize();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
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
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        onClick={() => input.current?.click()}
        aria-label={localize('com_ui_whatsapp_file_pick')}
      >
        <Paperclip aria-hidden="true" className="size-4" />
      </Button>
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
          className="border-border-medium bg-surface-primary absolute bottom-full left-0 z-10 mb-1 w-64 space-y-1 rounded-theme-surface border p-2"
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

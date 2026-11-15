import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Alert, Button, Input, Textarea } from '@librechat/client';
import type {
  PrivateEmailDraftPreviewContent,
  PrivateEmailDraftEdit,
} from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

const address = z
  .string()
  .email()
  .max(254)
  .regex(/^[\x21-\x7e]+$/);
const parseAddresses = (value: string) =>
  value.trim() ? value.split(',').map((item) => item.trim()) : [];

/** Editor for an already authenticated draft snapshot; actions are owned by its host. */
export default function SavedDraftEditor({
  draft,
  busy,
  onCancel,
  onSend,
  onChange,
  canSend = true,
}: {
  draft: PrivateEmailDraftPreviewContent;
  busy: boolean;
  onCancel: () => void;
  onSend: (edit: PrivateEmailDraftEdit) => void;
  onChange?: (edit: PrivateEmailDraftEdit | null) => void;
  canSend?: boolean;
}) {
  const localize = useLocalize();
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState(draft.to);
  const [cc, setCc] = useState(draft.cc);
  const [subject, setSubject] = useState(draft.subject);
  const [text, setText] = useState(draft.text);
  const recipients = parseAddresses(to);
  const copies = parseAddresses(cc);
  const all = [...recipients, ...copies];
  const valid =
    recipients.length > 0 &&
    recipients.length <= 20 &&
    copies.length <= 20 &&
    all.every((item) => address.safeParse(item).success) &&
    new Set(all).size === all.length &&
    subject.length <= 998 &&
    !/\p{Cc}/u.test(subject) &&
    !text.includes('\0') &&
    new TextEncoder().encode(text).length <= 64 * 1024;
  useEffect(() => {
    onChange?.(valid ? { to: parseAddresses(to), cc: parseAddresses(cc), subject, text } : null);
  }, [onChange, valid, to, cc, subject, text]);
  return (
    <div className="flex max-h-[70vh] min-h-0 flex-col gap-3">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        {editing ? (
          <>
            <label className="block space-y-1">
              <span>{localize('com_ui_email_draft_to')}</span>
              <Input value={to} disabled={busy} onChange={(event) => setTo(event.target.value)} />
            </label>
            <label className="block space-y-1">
              <span>{localize('com_ui_email_draft_cc')}</span>
              <Input value={cc} disabled={busy} onChange={(event) => setCc(event.target.value)} />
            </label>
            <label className="block space-y-1">
              <span>{localize('com_ui_email_draft_subject')}</span>
              <Input
                value={subject}
                maxLength={998}
                disabled={busy}
                onChange={(event) => setSubject(event.target.value)}
              />
            </label>
            <label className="block space-y-1">
              <span>{localize('com_ui_email_draft_body')}</span>
              <Textarea
                value={text}
                rows={12}
                disabled={busy}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <p>
              <strong>{localize('com_ui_email_draft_to')}:</strong> {to}
            </p>
            {cc && (
              <p>
                <strong>{localize('com_ui_email_draft_cc')}:</strong> {cc}
              </p>
            )}
            <h3 className="text-base font-semibold break-words">{subject}</h3>
            <p className="break-words whitespace-pre-wrap">{text}</p>
          </>
        )}
        {draft.attachments.length > 0 && (
          <div>
            <p className="font-semibold">{localize('com_ui_email_attachments')}</p>
            <ul className="list-inside list-disc">
              {draft.attachments.map((attachment, index) => (
                <li key={`${attachment.filename}:${index}`}>{attachment.filename}</li>
              ))}
            </ul>
          </div>
        )}
        {!valid && <Alert variant="warning">{localize('com_ui_email_invalid_draft')}</Alert>}
      </div>
      <div className="border-border-light flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => setEditing(!editing)}
        >
          {localize('com_ui_email_edit_message')}
        </Button>
        <div className="flex gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            {localize('com_ui_email_cancel_message')}
          </Button>
          <Button
            type="button"
            variant="submit"
            disabled={busy || !valid || !canSend}
            onClick={() => onSend({ to: recipients, cc: copies, subject, text })}
          >
            {localize('com_ui_email_send_message')}
          </Button>
        </div>
      </div>
    </div>
  );
}

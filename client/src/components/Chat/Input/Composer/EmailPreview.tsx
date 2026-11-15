import { useEffect, useRef } from 'react';
import { Button } from '@librechat/client';
import { useQuery } from '@tanstack/react-query';
import {
  QueryKeys,
  getPrivateEmailSourceDetail,
  issuePrivateEmailSearchReference,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { isLeafSessionCurrent } from '~/data-provider/Leaf/session';
import useLocalize from '~/hooks/useLocalize';

export default function EmailPreview({
  userId,
  generation,
  mailboxId,
  mailboxRevision,
  folder,
  uid,
  uidValidity,
  onBack,
  sourceAction,
}: {
  userId: string;
  generation: number;
  mailboxId: string;
  mailboxRevision: number;
  folder: string;
  uid: string;
  uidValidity: string;
  onBack?: () => void;
  sourceAction?: ReactNode;
}) {
  const localize = useLocalize();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const detail = useQuery(
    [
      QueryKeys.leafPrivateEmailSourceDetail,
      userId,
      generation,
      mailboxId,
      mailboxRevision,
      folder,
      uidValidity,
      uid,
    ],
    async ({ signal }) => {
      const assertCurrent = () => {
        if (!isLeafSessionCurrent({ accountId: userId, generation })) {
          throw new Error('EMAIL_SESSION_RETIRED');
        }
      };
      assertCurrent();
      const reference = await issuePrivateEmailSearchReference(
        mailboxId,
        { folder, uid, uidValidity, mailboxRevision },
        signal,
      );
      assertCurrent();
      const result = await getPrivateEmailSourceDetail(
        { handle: reference.handle },
        mailboxId,
        signal,
      );
      assertCurrent();
      if (
        result.source.sourceId !== reference.sourceId ||
        result.source.sourceRevision !== reference.sourceRevision ||
        result.data.message.uid !== uid
      ) {
        throw new Error('EMAIL_SOURCE_CHANGED');
      }
      return result.data;
    },
    { cacheTime: 0, retry: false, refetchOnWindowFocus: false },
  );
  return (
    <section className="space-y-3" aria-label={localize('com_ui_email_preview')}>
      {onBack && (
        <>
          <Button type="button" variant="outline" size="sm" onClick={onBack}>
            {localize('com_ui_back')}
          </Button>
          <h3 ref={heading} tabIndex={-1} className="font-semibold break-words">
            {localize('com_ui_email_preview')}
          </h3>
        </>
      )}
      {detail.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {detail.isError && (
        <div role="alert" className="space-y-2">
          <p>{localize('com_ui_email_preview_failed')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void detail.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {!detail.isFetching && !detail.isError && detail.data && (
        <>
          {sourceAction}
          <h4 className="font-medium break-words">
            {detail.data.message.subject || localize('com_ui_leaf_search_email_no_subject')}
          </h4>
          <p className="text-text-secondary break-words">
            {[detail.data.message.from, detail.data.message.to, detail.data.message.date]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {detail.data.bodyUnavailable ? (
            <p role="status">{localize('com_ui_email_preview_body_unavailable')}</p>
          ) : (
            <p className="break-words whitespace-pre-wrap">{detail.data.body}</p>
          )}
          {detail.data.bodyTruncated && (
            <p role="status">{localize('com_ui_email_preview_partial')}</p>
          )}
          {detail.data.attachments.length > 0 && (
            <ul aria-label={localize('com_ui_attachments')} className="list-inside list-disc">
              {detail.data.attachments.map((attachment, index) => (
                <li key={index} className="break-words">
                  {attachment.filename}
                </li>
              ))}
            </ul>
          )}
          {detail.data.attachmentsTruncated && (
            <p role="status">{localize('com_ui_email_preview_partial')}</p>
          )}
        </>
      )}
    </section>
  );
}

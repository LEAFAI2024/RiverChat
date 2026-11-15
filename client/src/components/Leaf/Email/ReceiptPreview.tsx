import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { atom, useAtom } from 'jotai';
import { Alert, Button } from '@librechat/client';
import { ExternalLink } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPrivateEmailDraftPreview,
  getManualEmailDraftReceipts,
  prepareManualEmailDraft,
  QueryKeys,
  sendManualEmailDraft,
} from 'librechat-data-provider';
import type {
  PrivateEmailDraftEdit,
  PrivateEmailDraftPreview,
  PrivateEmailSentPreview,
} from 'librechat-data-provider';
import type { PrivateEmailCrsReport } from './report';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { usePrivateEmailMailboxes } from '~/data-provider/Leaf/privateEmail';
import EmailPreview from '~/components/Chat/Input/Composer/EmailPreview';
import { useInteractionNavigation } from '~/components/InteractionHost';
import InteractionPanel from '~/components/InteractionPanel';
import { useAuthContext, useLocalize } from '~/hooks';
import SavedDraftEditor from './SavedDraftEditor';
import EmailMark from './Mark';

type Preview =
  | { kind: 'draft'; value: PrivateEmailDraftPreview }
  | { kind: 'sent'; value: PrivateEmailSentPreview };

export default function ReceiptPreview({
  preview,
  report,
}: {
  preview: Preview;
  report?: PrivateEmailCrsReport | null;
}) {
  const localize = useLocalize();
  const surfaceKey = useId();
  const activate = useInteractionNavigation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useAtom(useMemo(() => atom(false), []));
  const title = localize(
    preview.kind === 'draft' ? 'com_ui_email_open_approval_draft' : 'com_ui_email_open_sent',
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          ref={trigger}
          variant="hyperlink"
          size="bare"
          className="w-fit max-w-full"
          aria-haspopup="dialog"
          onClick={() => (open ? activate(surfaceKey) : setOpen(true))}
        >
          <EmailMark className="size-8" />
          {title}
        </Button>
        {report?.score !== undefined && (
          <span className="text-text-secondary text-sm">
            {localize('com_ui_email_crs_score', { score: report.score })}
          </span>
        )}
      </div>
      {preview.kind === 'draft' && <DraftReceipts preview={preview.value} />}
      {open && (
        <ReceiptPanel
          preview={preview}
          report={report}
          title={title}
          surfaceKey={surfaceKey}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

function DraftReceipts({ preview }: { preview: PrivateEmailDraftPreview }) {
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const userId = user?.id ?? '';
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const current = () => isLeafSessionCurrent({ accountId: userId, generation });
  const query = useQuery(
    [QueryKeys.leafPrivateEmailManualReceipts, userId, generation, preview],
    async () => {
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      const sent = await getManualEmailDraftReceipts(preview);
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      return sent;
    },
    {
      enabled: isAuthenticated && user?.provider === 'leaf' && current(),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  return (
    <>
      {query.isError && (
        <Alert variant="warning">{localize('com_ui_email_receipts_unavailable')}</Alert>
      )}
      {query.data?.map((sent) => (
        <ReceiptPreview
          key={`${sent.folder}:${sent.uidValidity}:${sent.uid}`}
          preview={{ kind: 'sent', value: sent }}
        />
      ))}
    </>
  );
}

function ReceiptPanel({
  preview,
  report,
  title,
  surfaceKey,
  onClose,
}: {
  preview: Preview;
  report?: PrivateEmailCrsReport | null;
  title: string;
  surfaceKey: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const { isAuthenticated, user } = useAuthContext();
  const userId = user?.id ?? '';
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const enabled =
    isAuthenticated &&
    user?.provider === 'leaf' &&
    isLeafSessionCurrent({ accountId: userId, generation });
  const mailboxes = usePrivateEmailMailboxes(userId, enabled);
  const mailbox = mailboxes.data?.mailboxes.find(
    (item) =>
      item.id === preview.value.mailboxId && item.revision === preview.value.mailboxRevision,
  );

  let content = <Alert variant="warning">{localize('com_ui_email_preview_failed')}</Alert>;
  if (enabled && mailboxes.isLoading) {
    content = <p role="status">{localize('com_ui_loading')}</p>;
  } else if (enabled && !mailboxes.isError && mailbox) {
    content =
      preview.kind === 'draft' ? (
        <DraftContent
          preview={preview.value}
          userId={userId}
          generation={generation}
          onClose={onClose}
        />
      ) : (
        <EmailPreview
          {...preview.value}
          userId={userId}
          generation={generation}
          sourceAction={<SourceLink preview={preview.value} />}
        />
      );
  }

  return (
    <InteractionPanel
      title={title}
      showSingleTab={preview.kind === 'draft'}
      surfaceKey={surfaceKey}
      target={(enabled && mailbox?.emailAddress) || localize('com_ui_email_title')}
      onClose={onClose}
    >
      {preview.kind === 'sent' && report?.score !== undefined && (
        <p className="text-text-secondary mb-3 text-sm">
          {localize('com_ui_email_crs_score', { score: report.score })}
        </p>
      )}
      {content}
    </InteractionPanel>
  );
}

function SourceLink({ preview }: { preview: PrivateEmailSentPreview }) {
  const localize = useLocalize();
  const location = useLocation();
  return (
    <Link
      to="/email"
      state={{
        returnTo: location.pathname + location.search + location.hash,
        roundcubeSource: preview,
      }}
      className="text-text-primary inline-flex items-center gap-2 underline"
    >
      <ExternalLink className="size-4" aria-hidden="true" />
      {localize('com_ui_email_open_roundcube_source')}
    </Link>
  );
}

function DraftContent({
  preview,
  userId,
  generation,
  onClose,
}: {
  preview: PrivateEmailDraftPreview;
  userId: string;
  generation: number;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const current = () => isLeafSessionCurrent({ accountId: userId, generation });
  const query = useQuery(
    ['leaf-private-email-draft-preview', userId, generation, preview],
    async () => {
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      const data = await getPrivateEmailDraftPreview(preview);
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      return data;
    },
    { retry: false, cacheTime: 0, refetchOnWindowFocus: false },
  );
  if (query.isLoading) return <p role="status">{localize('com_ui_loading')}</p>;
  if (
    query.isError ||
    !query.data ||
    !Array.isArray(query.data.attachments) ||
    !/^[a-f0-9]{64}$/.test(query.data.revision)
  ) {
    return <Alert variant="warning">{localize('com_ui_email_preview_failed')}</Alert>;
  }
  return (
    <ManualDraft
      preview={preview}
      draft={query.data}
      userId={userId}
      generation={generation}
      onClose={onClose}
    />
  );
}

function ManualDraft({
  preview,
  draft,
  userId,
  generation,
  onClose,
}: {
  preview: PrivateEmailDraftPreview;
  draft: NonNullable<Awaited<ReturnType<typeof getPrivateEmailDraftPreview>>>;
  userId: string;
  generation: number;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState<PrivateEmailDraftEdit | null>(null);
  const [settledEdit, setSettledEdit] = useState<PrivateEmailDraftEdit | null>(null);
  const sendStarted = useRef(false);
  const setCurrentEdit = useCallback((value: PrivateEmailDraftEdit | null) => setEdit(value), []);
  useEffect(() => {
    const timeout = setTimeout(() => setSettledEdit(edit), 500);
    return () => clearTimeout(timeout);
  }, [edit]);
  const reviewMatches = edit !== null && JSON.stringify(edit) === JSON.stringify(settledEdit);
  const current = () => isLeafSessionCurrent({ accountId: userId, generation });
  const review = useQuery(
    [
      QueryKeys.leafPrivateEmailManualReview,
      userId,
      generation,
      preview,
      draft.revision,
      settledEdit,
    ],
    async () => {
      if (!current() || !settledEdit) throw new Error('EMAIL_SESSION_RETIRED');
      const result = await prepareManualEmailDraft({
        draft: preview,
        revision: draft.revision,
        edit: settledEdit,
      });
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      return result;
    },
    { enabled: reviewMatches, retry: false, cacheTime: 0, refetchOnWindowFocus: false },
  );
  const send = useMutation({
    mutationKey: [QueryKeys.leafPrivateEmailManualSend],
    mutationFn: async (ticket: string) => {
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      const result = await sendManualEmailDraft(ticket);
      if (!current()) throw new Error('EMAIL_SESSION_RETIRED');
      return result;
    },
    onSuccess: () =>
      queryClient.invalidateQueries([
        QueryKeys.leafPrivateEmailManualReceipts,
        userId,
        generation,
        preview,
      ]),
    retry: false,
  });
  if (send.isSuccess) {
    return (
      <div className="space-y-3">
        <p role="status">{localize('com_ui_email_send_accepted')}</p>
        {send.data.sent && <SourceLink preview={send.data.sent} />}
      </div>
    );
  }
  return (
    <article className="space-y-3 break-words">
      <SourceLink
        preview={{
          mailboxId: preview.mailboxId,
          mailboxRevision: preview.mailboxRevision,
          folder: preview.folder,
          uid: String(preview.uid),
          uidValidity: String(preview.uidValidity),
        }}
      />
      {(!reviewMatches || review.isFetching) && (
        <p role="status">{localize('com_ui_email_checking_draft')}</p>
      )}
      {reviewMatches && review.data?.score !== undefined && (
        <p>{localize('com_ui_email_crs_score', { score: review.data.score })}</p>
      )}
      {review.isError && <Alert variant="warning">{localize('com_ui_email_review_failed')}</Alert>}
      {send.isError && <Alert variant="warning">{localize('com_ui_email_send_uncertain')}</Alert>}
      <SavedDraftEditor
        draft={draft}
        busy={send.isLoading}
        canSend={reviewMatches && !!review.data && !review.isFetching && !send.isError}
        onChange={setCurrentEdit}
        onCancel={onClose}
        onSend={(value) => {
          if (
            sendStarted.current ||
            !reviewMatches ||
            !review.data ||
            !current() ||
            JSON.stringify(value) !== JSON.stringify(edit)
          )
            return;
          sendStarted.current = true;
          send.mutate(review.data.ticket);
        }}
      />
    </article>
  );
}

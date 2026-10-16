import { memo, useMemo, useEffect, useState } from 'react';
import { useRecoilValue } from 'recoil';
import { useForm } from 'react-hook-form';
import { Button, Spinner } from '@librechat/client';
import { useParams } from 'react-router-dom';
import { Constants, buildTree } from 'librechat-data-provider';
import type { TChatProject, TMessage } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { ChatFormValues } from '~/common';
import {
  useAddedResponse,
  useResumeOnLoad,
  useAdaptiveSSE,
  useChatHelpers,
  useQueueDrain,
  useLocalize,
} from '~/hooks';
import { ChatContext, AddedChatContext, ChatFormProvider, useFileMapContext } from '~/Providers';
import ConversationStarters from './Input/ConversationStarters';
import MessagesView from './Messages/MessagesView';
import Presentation from './Presentation';
import ChatForm from './Input/ChatForm';
import Landing from './Landing';
import Header from './Header';
import { GroupSwitch, WorkPanel } from '~/components/Leaf';
import { useAuthContext } from '~/hooks/AuthContext';
import { WorkSelectionProvider, useWorkSelection } from './Selection/context';
import WorkSelectionTray from './Selection/Tray';
import ReplySheet from './Selection/ReplySheet';
import ApprovalHistory from './Selection/ApprovalHistory';
import type { WhatsAppChatReference, WorkReference } from './Selection/work';
import Footer from './Footer';
import { cn } from '~/utils';
import store from '~/store';

function LoadingSpinner() {
  return (
    <div className="relative flex-1 overflow-hidden overflow-y-auto">
      <div className="relative flex h-full items-center justify-center">
        <Spinner className="text-text-primary" />
      </div>
    </div>
  );
}

function ReplySheetHost({ userId, conversationId }: { userId: string; conversationId: string }) {
  const selection = useWorkSelection();
  const draft = selection?.replyDraft;
  if (!selection || !draft) return null;
  const chats = draft.references.filter(
    (reference): reference is WhatsAppChatReference => reference.kind === 'whatsapp_chat',
  );
  const references = draft.references.filter(
    (reference): reference is WorkReference => reference.kind !== 'whatsapp_chat',
  );
  if (!chats.length) return null;
  return (
    <ReplySheet
      key={draft.messageId}
      userId={userId}
      conversationId={conversationId}
      messageId={draft.messageId}
      draft={draft.text}
      recoveredFromStorage={draft.recoveredFromStorage}
      chats={chats}
      references={references}
      onDismiss={selection.dismissReplyDraft}
    />
  );
}

function ChatView({
  index = 0,
  project,
  messagesQuery,
}: {
  index?: number;
  project?: TChatProject;
  messagesQuery: Pick<QueryObserverResult<TMessage[]>, 'data' | 'isLoading' | 'isFetching'> &
    Partial<Pick<QueryObserverResult<TMessage[]>, 'isError' | 'refetch'>>;
}) {
  const [workOpen, setWorkOpen] = useState(false);
  const { conversationId } = useParams();
  const { user } = useAuthContext();
  useEffect(() => setWorkOpen(false), [conversationId]);
  const localize = useLocalize();
  const rootSubmission = useRecoilValue(store.submissionByIndex(index));
  const centerFormOnLanding = useRecoilValue(store.centerFormOnLanding);

  const methods = useForm<ChatFormValues>({
    defaultValues: { text: '' },
  });

  const fileMap = useFileMapContext();

  const { data: messages, isLoading, isFetching, isError, refetch } = messagesQuery;
  const messagesTree = useMemo(() => {
    if (messages == null) return null;
    const dataTree = buildTree({ messages, fileMap });
    return dataTree?.length === 0 ? null : (dataTree ?? null);
  }, [messages, fileMap]);

  const chatHelpers = useChatHelpers(index, conversationId);
  const addedChatHelpers = useAddedResponse();

  const activeConversation =
    chatHelpers.conversation?.conversationId === conversationId
      ? chatHelpers.conversation
      : undefined;
  const activeSubagentThread = activeConversation?.subagentThread;

  useAdaptiveSSE(rootSubmission, chatHelpers, false, index);

  // Auto-resume if navigating back to conversation with active job.
  // Wait for messages to load AND the warm-cache background revalidation to
  // settle: a stale invalidated cache mounts with isLoading false while the
  // refetch is in flight, and resume must not build from (or race) it.
  useResumeOnLoad(conversationId, chatHelpers.getMessages, index, !isLoading && !isFetching);

  // Auto-send queued follow-up messages once a run finishes cleanly.
  useQueueDrain(index, conversationId, chatHelpers.ask);

  let content: JSX.Element | null | undefined;
  const isLandingPage =
    (!messagesTree || messagesTree.length === 0) &&
    (conversationId === Constants.NEW_CONVO || !conversationId);
  const isProjectLandingPage = isLandingPage && project != null;
  const messageReadError = (
    <>
      <p>{localize('com_agents_error_generic')}</p>
      {refetch && (
        <Button variant="outline" onClick={() => void refetch()}>
          {localize('com_ui_leaf_retry')}
        </Button>
      )}
    </>
  );

  if (isError && !isLandingPage) {
    content =
      messages == null ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4" role="alert">
          {messageReadError}
        </div>
      ) : (
        <>
          <div
            className="flex shrink-0 flex-wrap items-center justify-center gap-3 p-4"
            role="alert"
          >
            {messageReadError}
          </div>
          <MessagesView messagesTree={messagesTree} />
        </>
      );
  } else if (isLoading && conversationId !== Constants.NEW_CONVO) {
    content = <LoadingSpinner />;
  } else if (!isLandingPage) {
    // A saved conversation may legitimately have no messages (voice bootstrap).
    // Once the read settles, an empty list is not a navigation/loading state.
    content = <MessagesView messagesTree={messagesTree} />;
  } else {
    content = <Landing centerFormOnLanding={centerFormOnLanding} />;
  }

  const chatFormPlaceholder =
    isProjectLandingPage && project
      ? localize('com_ui_new_chat_in_project', { name: project.name })
      : undefined;

  // Recoil conversation can lag the route during navigation; only announce a
  // title that belongs to the conversation currently in the URL.
  const conversationTitle =
    chatHelpers.conversation?.conversationId === conversationId
      ? chatHelpers.conversation?.title?.trim()
      : undefined;
  const pageHeading =
    isLandingPage || !conversationTitle ? localize('com_ui_new_chat') : conversationTitle;
  const parentConversationId = activeSubagentThread?.parentConversationId;
  /** Durable child threads are an execution record owned by their parent agent.
   * Human continuation is a separate future fork/promotion flow, never an
   * in-place mutation of this canonical child transcript. */
  const isSubagentThreadReadOnly = activeSubagentThread != null;

  return (
    <WorkSelectionProvider
      key={`${user?.id ?? ''}:${conversationId ?? 'new'}`}
      userId={user?.id ?? ''}
      messages={messages}
    >
      <ReplySheetHost userId={user?.id ?? ''} conversationId={conversationId ?? ''} />
      <ChatFormProvider {...methods}>
        <ChatContext.Provider value={chatHelpers}>
          <AddedChatContext.Provider value={addedChatHelpers}>
            <Presentation>
              <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden">
                <h1 className="sr-only">{pageHeading}</h1>
                <Header
                  parentConversationId={parentConversationId}
                  readOnly={isSubagentThreadReadOnly}
                />
                {index === 0 && <GroupSwitch workOpen={workOpen} onWorkOpenChange={setWorkOpen} />}
                {index === 0 && !isLandingPage && !isSubagentThreadReadOnly && conversationId && (
                  <div className="flex justify-end px-4 py-1">
                    <ApprovalHistory userId={user?.id ?? ''} conversationId={conversationId} />
                  </div>
                )}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
                  <div
                    className={cn(
                      'flex min-h-0 min-w-0 flex-1 flex-col',
                      isLandingPage
                        ? 'flex-1 items-center justify-end sm:justify-center'
                        : 'overflow-hidden',
                    )}
                  >
                    {content}
                    <div
                      className={cn(
                        'w-full min-w-0 shrink-0',
                        !isLandingPage && 'scrollbar-gutter-spacer',
                        isLandingPage && 'max-w-3xl transition-all duration-200 xl:max-w-4xl',
                      )}
                    >
                      {isLandingPage && <ConversationStarters />}
                      {isSubagentThreadReadOnly ? (
                        <div
                          className="mx-auto w-full max-w-3xl px-4 py-3 text-center text-sm text-text-secondary xl:max-w-4xl"
                          role="note"
                        >
                          {localize('com_ui_subagent_thread_read_only')}
                        </div>
                      ) : (
                        <div className="relative">
                          <WorkSelectionTray />
                          <ChatForm
                            index={index}
                            placeholder={chatFormPlaceholder}
                            project={isProjectLandingPage ? project : undefined}
                          />
                        </div>
                      )}
                      {!isLandingPage && <Footer />}
                    </div>
                  </div>
                  {isLandingPage && <Footer />}
                  {index === 0 &&
                    workOpen &&
                    conversationId &&
                    conversationId !== Constants.NEW_CONVO && (
                      <WorkPanel onClose={() => setWorkOpen(false)} />
                    )}
                </div>
              </div>
            </Presentation>
          </AddedChatContext.Provider>
        </ChatContext.Provider>
      </ChatFormProvider>
    </WorkSelectionProvider>
  );
}

export default memo(ChatView);

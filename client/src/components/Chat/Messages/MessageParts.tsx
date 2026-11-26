import React, { useMemo, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilValue } from 'recoil';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { TMessageProps, TMessageIcon } from '~/common';
import {
  mergeWorkReferences,
  referencesFromAssistantMessage,
  selectableWorkReferences,
} from '~/components/Chat/Selection/work';
import {
  getSocialSourceAgent,
  getSocialSourceName,
  isCurrentUserMessage,
} from '~/utils/messagePresentation';
import {
  cn,
  getMessageAriaLabel,
  areMessageRowPropsEqual,
  getHeaderPrefixForScreenReader,
} from '~/utils';
import { useLocalize, useAttachments, useMessageHelpers, useContentMetadata } from '~/hooks';
import ResumeAuthorHeader from '~/components/Chat/Messages/Content/Parts/ResumeAuthorHeader';
import { InlineWorkReferencesProvider } from '~/components/Chat/Selection/inlineReferences';
import PreviewReferenceLoader from '~/components/Chat/Selection/PreviewReferenceLoader';
import { ErrorSourceProvider } from '~/components/Messages/Content/Error/source';
import { getHeaderHoverLabel } from '~/components/Chat/Messages/ui/HeaderLabel';
import { revealOnRowHoverClasses, messageFooterClasses } from './styles';
import { useWorkSelection } from '~/components/Chat/Selection/context';
import { useAgentsMapContext } from '~/Providers/AgentsMapContext';
import MessageRow from '~/components/Chat/Messages/ui/MessageRow';
import MessageIcon from '~/components/Chat/Messages/MessageIcon';
import { showThinkingAtom } from '~/store/showThinking';
import Elapsed, { shouldShowElapsed } from './Elapsed';
import ContentParts from './Content/ContentParts';
import SiblingSwitch from './SiblingSwitch';
import { AuthorContext } from '~/Providers';
import HoverButtons from './HoverButtons';
import SubRow from './SubRow';
import store from '~/store';

/**
 * The one header every assistant message hands its parts. It reads the author from
 * `AuthorContext`, so the author resolving after paint cannot break the parts' memo.
 */
const RESUME_AUTHOR_HEADER = <ResumeAuthorHeader />;

function MessageParts(props: TMessageProps) {
  const localize = useLocalize();
  const { message, siblingIdx, siblingCount, setSiblingIdx } = props;
  const previewTargetRef = useRef<HTMLDivElement>(null);
  const { attachments, searchResults } = useAttachments({
    messageId: message?.messageId,
    attachments: message?.attachments,
  });
  const {
    edit,
    index,
    agent,
    isLast,
    enterEdit,
    assistant,
    handleScroll,
    conversation,
    isSubmitting,
    latestMessageId,
    handleContinue,
    copyToClipboard,
    getCanCopy,
    regenerateMessage,
    hasConfiguredSender,
  } = useMessageHelpers(props, searchResults);

  const maximizeChatSpace = useRecoilValue(store.maximizeChatSpace);
  const autoExpandTools = useRecoilValue(store.autoExpandTools);
  const showThinking = useAtomValue(showThinkingAtom);
  const workSelection = useWorkSelection();
  const { messageId = null, isCreatedByUser } = message ?? {};
  const agentsMap = useAgentsMapContext();
  const socialAgent = getSocialSourceAgent(message, agentsMap);
  const isCurrentUser = isCurrentUserMessage(message);

  const name = useMemo(() => {
    let result = '';
    if (message?.socialSource?.kind === 'openim') {
      result = getSocialSourceName(message, socialAgent) ?? '';
    } else if (isCurrentUser) {
      result = localize('com_user_message');
    } else if (assistant) {
      result = assistant.name ?? localize('com_ui_assistant');
    } else if (agent) {
      result = agent.name ?? localize('com_ui_agent');
    }

    return result;
  }, [assistant, agent, isCurrentUser, localize, message, socialAgent]);

  const iconData: TMessageIcon = useMemo(
    () => ({
      endpoint: message?.endpoint ?? conversation?.endpoint,
      model: message?.model ?? conversation?.model,
      iconURL: message?.iconURL ?? conversation?.iconURL,
      modelLabel: name,
      isCreatedByUser: isCurrentUser,
    }),
    [
      name,
      conversation?.endpoint,
      conversation?.iconURL,
      conversation?.model,
      message?.model,
      message?.iconURL,
      message?.endpoint,
      isCurrentUser,
    ],
  );

  const author = useMemo(
    () => ({
      icon: (
        <MessageIcon
          iconData={iconData}
          assistant={assistant}
          agent={agent}
          socialAgent={socialAgent}
          socialSource={message?.socialSource}
        />
      ),
      label: name,
    }),
    [iconData, assistant, agent, socialAgent, name, message?.socialSource],
  );

  const { hasParallelContent } = useContentMetadata(message);

  if (!message) {
    return null;
  }

  const inlineWorkReferences = selectableWorkReferences(
    mergeWorkReferences(
      workSelection?.workReferenceEvidence ?? { references: [], conflicts: [] },
      referencesFromAssistantMessage(
        message.isCreatedByUser,
        message.isUserSubmitted,
        message.content?.filter((part): part is TMessageContentParts => part !== undefined),
      ),
    ),
  );

  return (
    <div
      className="w-full border-0 bg-transparent"
      onWheel={handleScroll}
      onTouchMove={handleScroll}
    >
      <div className="m-auto justify-center px-4 py-1 sm:px-0">
        <PreviewReferenceLoader message={message} targetRef={previewTargetRef} />
        <MessageRow
          id={messageId ?? ''}
          icon={author.icon}
          label={author.label}
          hoverLabel={getHeaderHoverLabel(
            hasConfiguredSender,
            socialAgent?.model ?? agent?.model,
            assistant?.model,
            message.model,
            conversation?.model,
          )}
          timestamp={message.createdAt ?? message.clientTimestamp}
          ariaLabel={getMessageAriaLabel(message, localize)}
          headerPrefix={getHeaderPrefixForScreenReader(message, localize, isCurrentUser)}
          isCreatedByUser={isCurrentUser}
          showAuthor={message.socialSource?.kind === 'openim'}
          hasParallelContent={hasParallelContent}
          fullWidth={maximizeChatSpace}
          isEditing={edit}
          bodyRef={previewTargetRef}
          footer={
            <SubRow classes={cn(messageFooterClasses, isCurrentUser && 'justify-end')}>
              {/* The reading holds the column start: it takes over the slot the streaming
                  dot vacates, so the retry navigation beside it — whose width the footer
                  reserves whether or not hover has revealed it — must never push the
                  timer inboard of that column. */}
              {shouldShowElapsed({
                isSubmitting,
                isLatestMessage: messageId === latestMessageId,
                isCreatedByUser,
                siblingIdx,
                siblingCount,
              }) && <Elapsed index={index} />}
              {/* While the answer is generating every other action is withheld, which
                  would otherwise leave this counter sitting alone under a half-written
                  response. It reveals on hover there, like the actions it sits with. */}
              <SiblingSwitch
                siblingIdx={siblingIdx}
                siblingCount={siblingCount}
                setSiblingIdx={setSiblingIdx}
                className={cn(
                  isSubmitting && messageId === latestMessageId && revealOnRowHoverClasses,
                )}
              />
              <HoverButtons
                index={index}
                isEditing={edit}
                message={message}
                enterEdit={enterEdit}
                conversation={conversation ?? null}
                regenerate={() => regenerateMessage()}
                copyToClipboard={copyToClipboard}
                getCanCopy={getCanCopy}
                handleContinue={handleContinue}
                latestMessageId={latestMessageId}
                isLast={isLast}
              />
            </SubRow>
          }
        >
          <AuthorContext.Provider value={author}>
            <ErrorSourceProvider message={message}>
              <InlineWorkReferencesProvider references={inlineWorkReferences}>
                <ContentParts
                  edit={edit}
                  isLast={isLast}
                  enterEdit={enterEdit}
                  siblingIdx={siblingIdx}
                  attachments={attachments}
                  isSubmitting={isSubmitting}
                  searchResults={searchResults}
                  manualSkills={message.manualSkills}
                  messageId={message.messageId}
                  renderOwnerId={message.clientQueueParentMessageId}
                  authorHeader={isCurrentUser ? undefined : RESUME_AUTHOR_HEADER}
                  setSiblingIdx={setSiblingIdx}
                  isCreatedByUser={message.isCreatedByUser}
                  isUserSubmitted={message.isUserSubmitted}
                  conversationId={conversation?.conversationId}
                  foldLiveActivity={!autoExpandTools}
                  showThinking={showThinking}
                  isLatestMessage={messageId === latestMessageId}
                  content={message.content as Array<TMessageContentParts | undefined>}
                />
              </InlineWorkReferencesProvider>
            </ErrorSourceProvider>
          </AuthorContext.Provider>
        </MessageRow>
      </div>
    </div>
  );
}

export default React.memo(MessageParts, areMessageRowPropsEqual);

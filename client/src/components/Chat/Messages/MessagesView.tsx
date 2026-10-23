import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { Button } from '@librechat/client';
import { Constants } from 'librechat-data-provider';
import { useIsSubmitting } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import {
  useLocalize,
  useScreenshot,
  useScrollbarGutter,
  useMessageScrolling,
  useConversationSeen,
} from '~/hooks';
import { MessagePartsHostProvider, appMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import { MessagesViewProvider, useChatContext, useFileMapContext } from '~/Providers';
import { RowMountProvider, useProgressiveRowMount } from '~/hooks/Messages';
import { useChatSurface } from '~/components/Chat/Subagents/surface';
import useThreadRows from '~/hooks/Messages/useThreadRows';
import PendingSteers from './Content/Parts/PendingSteers';
import { autoScrollAtom } from '~/store/autoScroll';
import { FLAT_THREAD, ThreadList } from './Thread';
import { fontSizeAtom } from '~/store/fontSize';
import MultiMessage from './MultiMessage';
import ScrollButton from './ScrollButton';
import PendingTurn from './PendingTurn';
import MessageNav from './MessageNav';
import { cn } from '~/utils';

function MessagesViewContent({
  messagesTree: _messagesTree,
  messages,
  olderMessages,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
}) {
  const localize = useLocalize();
  const fontSize = useAtomValue(fontSizeAtom);
  const { screenshotTargetRef } = useScreenshot();
  const [currentEditId, setCurrentEditId] = useState<number | string | null>(-1);
  const isEditing = currentEditId != null && currentEditId !== -1;
  const isEditingRef = useRef(isEditing);
  isEditingRef.current = isEditing;
  const [isPrepending, setIsPrepending] = useState(false);
  const beforePrepend = useRef<{
    height: number;
    firstId?: string;
    conversationId?: string;
    completedOlderRequest: number;
    anchor?: { element: HTMLElement; documentOffset: number };
  } | null>(null);
  const jumpToLatestAfterFetch = useRef<{ conversationId: string; revision: number } | null>(null);

  const {
    conversation,
    contentRef,
    scrollableRef,
    messagesEndRef,
    handleSmoothToRef,
    debouncedHandleScroll,
    handleNearBottomChange,
  } = useMessageScrolling(_messagesTree);

  useScrollbarGutter(scrollableRef);
  const { conversationId } = conversation ?? {};

  const { index, latestMessageId, latestMessageDepth, messagesKey } = useChatContext();
  const renderedConversationId =
    _messagesTree?.[0]?.conversationId ?? (messagesKey || conversationId);

  useLayoutEffect(() => {
    const pendingJump = jumpToLatestAfterFetch.current;
    if (pendingJump) {
      if (pendingJump.conversationId !== renderedConversationId) {
        jumpToLatestAfterFetch.current = null;
      } else if (olderMessages?.isLoadingLatest) {
        return;
      } else if (olderMessages?.loadLatestError) {
        jumpToLatestAfterFetch.current = null;
      } else if (
        (olderMessages?.latestPageRevision ?? pendingJump.revision) > pendingJump.revision
      ) {
        const scrollable = scrollableRef.current;
        if (scrollable) {
          scrollable.scrollTop = scrollable.scrollHeight;
        }
        jumpToLatestAfterFetch.current = null;
        beforePrepend.current = null;
        return;
      } else {
        jumpToLatestAfterFetch.current = null;
      }
    }
    const snapshot = beforePrepend.current;
    const scrollable = scrollableRef.current;
    if (!snapshot || !scrollable) return;
    if (snapshot.conversationId !== messages?.[0]?.conversationId) {
      beforePrepend.current = null;
      setIsPrepending(false);
      return;
    }
    if (snapshot.firstId === messages?.[0]?.messageId) return;
    if (snapshot.firstId && !messages?.some((message) => message.messageId === snapshot.firstId)) {
      beforePrepend.current = null;
      setIsPrepending(false);
      return;
    }
    if (snapshot.anchor) {
      const original = snapshot.anchor.element;
      const replacement = original.id ? document.getElementById(original.id) : null;
      let liveAnchor: HTMLElement | null = null;
      if (original.isConnected && scrollable.contains(original)) {
        liveAnchor = original;
      } else if (replacement && scrollable.contains(replacement)) {
        liveAnchor = replacement;
      }
      if (liveAnchor) {
        const offset = liveAnchor.getBoundingClientRect().top + scrollable.scrollTop;
        scrollable.scrollTop += offset - snapshot.anchor.documentOffset;
      } else {
        scrollable.scrollTop += scrollable.scrollHeight - snapshot.height;
      }
    } else {
      scrollable.scrollTop += scrollable.scrollHeight - snapshot.height;
    }
    beforePrepend.current = null;
    setIsPrepending(false);
  }, [
    messages,
    scrollableRef,
    renderedConversationId,
    olderMessages?.isLoadingLatest,
    olderMessages?.loadLatestError,
    olderMessages?.latestPageRevision,
  ]);

  useEffect(() => {
    if (
      olderMessages?.loadOlderError ||
      (beforePrepend.current &&
        beforePrepend.current.conversationId !== messages?.[0]?.conversationId)
    ) {
      beforePrepend.current = null;
      setIsPrepending(false);
    }
  }, [messages, olderMessages?.loadOlderError]);

  useEffect(() => {
    const snapshot = beforePrepend.current;
    if (
      isPrepending &&
      snapshot &&
      (olderMessages?.completedOlderRequest ?? 0) > snapshot.completedOlderRequest &&
      snapshot.firstId === messages?.[0]?.messageId
    ) {
      beforePrepend.current = null;
      setIsPrepending(false);
    }
  }, [isPrepending, messages, olderMessages?.completedOlderRequest]);

  const loadOlder = () => {
    const scrollable = scrollableRef.current;
    if (!scrollable || mountWindow != null || !olderMessages?.loadOlder()) return;
    const viewport = scrollable.getBoundingClientRect();
    let anchor: { element: HTMLElement; documentOffset: number } | undefined;
    for (const element of scrollable.querySelectorAll<HTMLElement>('.message-render[id]')) {
      const row = element.getBoundingClientRect();
      if (row.bottom <= viewport.top || row.top >= viewport.bottom) continue;
      anchor = { element, documentOffset: row.top + scrollable.scrollTop };
      break;
    }
    beforePrepend.current = {
      height: scrollable.scrollHeight,
      firstId: messages?.[0]?.messageId,
      conversationId: messages?.[0]?.conversationId ?? undefined,
      completedOlderRequest: olderMessages.completedOlderRequest ?? 0,
      anchor,
    };
    setIsPrepending(true);
  };

  const loadLatest = () => {
    if (isEditingRef.current) return;
    const targetConversationId = renderedConversationId;
    const revision = olderMessages?.latestPageRevision ?? 0;
    if (targetConversationId && olderMessages?.loadLatest?.(() => !isEditingRef.current)) {
      beforePrepend.current = null;
      setIsPrepending(false);
      jumpToLatestAfterFetch.current = { conversationId: targetConversationId, revision };
    }
  };

  const fileMap = useFileMapContext();
  const threadRows = useThreadRows(FLAT_THREAD ? messages : null, conversationId, fileMap);
  const isSubmitting = useIsSubmitting(index);
  const { showScrollButton, maximizeChatSpace } = useChatSurface();
  const autoScroll = useAtomValue(autoScrollAtom);

  /** Direct measurement for the one trigger the observer cannot serve: after a messages
   *  revalidation commits, the end marker may sit where no threshold was crossed, so no
   *  report comes; the seen hook re-measures the committed tree instead. Mirrors the
   *  observer's near-bottom meaning: the end marker inside the scrollable viewport. */
  const measureNearBottom = useCallback(() => {
    const end = messagesEndRef.current;
    const scrollable = scrollableRef.current;
    if (!end || !scrollable) {
      return null;
    }
    return end.getBoundingClientRect().top <= scrollable.getBoundingClientRect().bottom + 1;
  }, [messagesEndRef, scrollableRef]);

  /** MessageRow owns the durable DOM id. Scoping the lookup to this content root prevents a stale
   * row in another mounted surface from proving a hidden sibling branch visible. A body child is
   * required because progressive mounting can expose the row shell before its body commits. */
  const isResponseRendered = useCallback(
    (messageId: string) => {
      const content = contentRef.current;
      const row = document.getElementById(messageId);
      if (!content || !row || !content.contains(row)) {
        return false;
      }
      const body = row.querySelector('[data-testid="message-body"]');
      return (
        body != null && (body.childElementCount > 0 || (body.textContent?.trim().length ?? 0) > 0)
      );
    },
    [contentRef],
  );

  /** Piggybacks the messages-end observer rather than adding a second one, and stays a plain
   *  callback so intersection flips keep re-rendering only `ScrollButton`. */
  const reportNearBottom = useConversationSeen(
    conversationId ?? undefined,
    isSubmitting,
    measureNearBottom,
    isResponseRendered,
  );
  const handleNearBottom = useCallback(
    (isNearBottom: boolean) => {
      handleNearBottomChange(isNearBottom);
      reportNearBottom(isNearBottom);
    },
    [handleNearBottomChange, reportNearBottom],
  );

  /** Re-arm from the conversation that owns the RENDERED tree: the Recoil
   *  conversation id lags the route during warm-cache navigation, and keying
   *  off it would first mount the new tree unwindowed, then narrow it after
   *  the fact, visibly unmounting rows the user is already reading. An empty
   *  tree has no message to name its owner, so the route's key stands in. */
  const treeConversationId = _messagesTree?.[0]?.conversationId ?? (messagesKey || conversationId);
  const mountWindow = useProgressiveRowMount({
    tailDepth: latestMessageDepth,
    anchorBottom: autoScroll || isSubmitting,
    isSubmitting,
    conversationId: treeConversationId,
    scrollableRef,
  });
  useEffect(() => {
    const isNearBottom = measureNearBottom();
    if (isNearBottom != null) {
      reportNearBottom(isNearBottom);
    }
  }, [latestMessageId, measureNearBottom, mountWindow, reportNearBottom, _messagesTree]);

  /* The redesign renders pending steers inside the streaming reply rather than
     as a stack floating over the bottom of the thread, so there is no band to
     reserve here and nothing publishes an overlay height. Composer panels that
     do float (an answer popover, a tool-approval review) are handled by
     ScrollButton through `composerOverlayCountFamily`. */
  const overlayConversationId = conversationId ?? Constants.NEW_CONVO;
  return (
    <>
      <div className="relative flex-1 overflow-hidden overflow-y-auto">
        <div className="relative h-full">
          {/* Progressive mounting pins a row itself; disable native anchoring to avoid double correction. */}
          <div
            className="scrollbar-gutter-stable overflow-y-auto"
            data-message-scroll-anchor
            onScroll={debouncedHandleScroll}
            ref={scrollableRef}
            style={
              {
                height: '100%',
                width: '100%',
                '--message-scroll-anchor': mountWindow != null || isPrepending ? 'none' : 'auto',
              } as CSSProperties
            }
          >
            <div ref={contentRef} className="flex flex-col pt-14 pb-9">
              {(olderMessages?.hasOlder ||
                olderMessages?.loadOlderError ||
                olderMessages?.hasLoadedOlder) && (
                <div className="flex flex-col items-center gap-2 pb-4">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {(olderMessages.hasOlder || olderMessages.loadOlderError) && (
                      <Button
                        variant="outline"
                        onClick={loadOlder}
                        disabled={
                          olderMessages.isLoadingOlder ||
                          olderMessages.isLoadingLatest ||
                          isPrepending ||
                          mountWindow != null
                        }
                      >
                        {localize('com_ui_load_older_messages')}
                      </Button>
                    )}
                    {olderMessages.hasLoadedOlder && (
                      <Button
                        variant="outline"
                        onClick={loadLatest}
                        disabled={!olderMessages.canLoadLatest || isEditing}
                      >
                        {localize('com_ui_back_to_latest_messages')}
                      </Button>
                    )}
                  </div>
                  {olderMessages.loadOlderError && (
                    <p role="alert">{localize('com_ui_load_older_messages_error')}</p>
                  )}
                  {olderMessages.loadLatestError && (
                    <p role="alert">{localize('com_ui_back_to_latest_messages_error')}</p>
                  )}
                </div>
              )}
              {(_messagesTree && _messagesTree.length == 0) || _messagesTree === null ? (
                <div
                  className={cn(
                    'text-text-secondary flex w-full items-center justify-center p-3',
                    fontSize,
                  )}
                >
                  {localize('com_ui_nothing_found')}
                </div>
              ) : (
                <>
                  <div
                    key={treeConversationId}
                    ref={screenshotTargetRef}
                    data-conversation-id={treeConversationId}
                    data-testid="screenshot-target"
                  >
                    <RowMountProvider mountWindow={mountWindow}>
                      {FLAT_THREAD && threadRows ? (
                        <ThreadList
                          rows={threadRows}
                          setCurrentEditId={setCurrentEditId}
                          currentEditId={currentEditId ?? null}
                        />
                      ) : (
                        <MultiMessage
                          messagesTree={_messagesTree}
                          messageId={conversationId ?? null}
                          setCurrentEditId={setCurrentEditId}
                          currentEditId={currentEditId ?? null}
                        />
                      )}
                    </RowMountProvider>
                  </div>
                  <PendingTurn
                    scrollableRef={scrollableRef}
                    messages={messages}
                    maximizeChatSpace={maximizeChatSpace}
                  />
                </>
              )}
              {/** The pending surface is renderer-independent: both ThreadList
               * and MultiMessage end at this shared thread tail. Keeping its
               * mount here also preserves recovery controls when the message
               * tree is temporarily empty during navigation or delivery.
               *
               * It keys off the RENDERED tree for the same reason the mount
               * window does: during warm-cache navigation the Recoil
               * conversation id still names the source chat, and its Cancel
               * and Escalate actions would mutate that run while sitting at
               * the destination thread's tail. */}
              {treeConversationId != null && (
                <PendingSteers
                  conversationId={treeConversationId}
                  index={index}
                  fullWidth={maximizeChatSpace}
                />
              )}
              <div id="messages-end" className="group h-0 w-full shrink-0" ref={messagesEndRef} />
            </div>
          </div>

          <ScrollButton
            conversationId={overlayConversationId}
            enabled={showScrollButton}
            maximizeChatSpace={maximizeChatSpace}
            scrollableRef={scrollableRef}
            messagesEndRef={messagesEndRef}
            scrollHandler={handleSmoothToRef}
            onNearBottomChange={handleNearBottom}
          />

          <MessageNav scrollableRef={scrollableRef} />
        </div>
      </div>
    </>
  );
}

export default function MessagesView({
  messagesTree,
  messages,
  olderMessages,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
}) {
  return (
    <MessagesViewProvider>
      <MessagePartsHostProvider host={appMessagePartsHost}>
        <MessagesViewContent
          messagesTree={messagesTree}
          messages={messages}
          olderMessages={olderMessages}
        />
      </MessagePartsHostProvider>
    </MessagesViewProvider>
  );
}

type OlderMessages = {
  hasOlder: boolean;
  hasLoadedOlder?: boolean;
  canLoadLatest?: boolean;
  isLoadingOlder: boolean;
  completedOlderRequest?: number;
  loadOlderError: boolean;
  loadOlder: () => boolean;
  isLoadingLatest?: boolean;
  loadLatestError?: boolean;
  latestPageRevision?: number;
  loadLatest?: (canReplace?: () => boolean) => boolean;
};

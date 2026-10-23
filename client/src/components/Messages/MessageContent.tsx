import React, { useRef } from 'react';
import type { RefObject } from 'react';
import type { TMessageProps } from '~/common';
import PreviewReferenceLoader from '~/components/Chat/Selection/PreviewReferenceLoader';
import { useMessageProcess, useMemoizedChatContext } from '~/hooks';
import { areMessageRowPropsEqual } from '~/utils';
import ContentRender from './ContentRender';

const MessageContainer = React.memo(function MessageContainer({
  handleScroll,
  children,
  bodyRef,
}: {
  handleScroll: (event?: unknown) => void;
  children: React.ReactNode;
  bodyRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      className="text-text-primary w-full border-0 bg-transparent"
      onWheel={handleScroll}
      onTouchMove={handleScroll}
      ref={bodyRef}
    >
      {children}
    </div>
  );
});

function MessageContent(props: TMessageProps) {
  const { handleScroll, isSubmitting } = useMessageProcess({
    message: props.message,
  });
  const { message } = props;
  const previewTargetRef = useRef<HTMLDivElement>(null);
  const { chatContext, effectiveIsSubmitting, latestMessageId, latestMessageDepth } =
    useMemoizedChatContext(message, isSubmitting);

  if (!message || typeof message !== 'object') {
    return null;
  }

  return (
    <MessageContainer handleScroll={handleScroll} bodyRef={previewTargetRef}>
      <div className="m-auto justify-center px-4 py-1 sm:px-0">
        <PreviewReferenceLoader message={message} targetRef={previewTargetRef} />
        <ContentRender
          {...props}
          chatContext={chatContext}
          isSubmitting={effectiveIsSubmitting}
          latestMessageId={latestMessageId}
          latestMessageDepth={latestMessageDepth}
        />
      </div>
    </MessageContainer>
  );
}

export default React.memo(MessageContent, areMessageRowPropsEqual);

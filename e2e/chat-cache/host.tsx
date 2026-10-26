import { createContext, useContext, useRef } from 'react';
import type { ButtonHTMLAttributes, PropsWithChildren } from 'react';
import type { TMessage } from 'librechat-data-provider';
import useVirtualMessageScrolling from '~/hooks/Messages/useVirtualMessageScrolling';

export const Host = createContext<{
  room: string;
  messages: TMessage[];
  streaming: boolean;
  busy: boolean;
}>({
  room: '',
  messages: [],
  streaming: false,
  busy: false,
});
export const MessagesViewProvider = ({ children }: PropsWithChildren) => <>{children}</>;
export const MessagePartsHostProvider = MessagesViewProvider;
export const appMessagePartsHost = {};
export const useMessagesConversation = () => ({
  conversation: { conversationId: useContext(Host).room },
});
const setAbortScroll = () => undefined;
export const useMessagesSubmission = () => ({
  isSubmitting: useContext(Host).streaming,
  setAbortScroll,
});
export const useIsSubmitting = () => useContext(Host).streaming;
export const useChatContext = () => {
  const h = useContext(Host);
  return {
    index: 0,
    messagesKey: h.room,
    latestMessageId: h.messages.at(-1)?.messageId,
    latestMessageDepth: h.messages.length - 1,
  };
};
const fileMap = {};
export const useFileMapContext = () => fileMap;
export const useChatSurface = () => ({ showScrollButton: true, maximizeChatSpace: false });
export const useScreenshot = () => ({ screenshotTargetRef: useRef(null) });
export const useScrollbarGutter = () => undefined;
export const useConversationSeen = () => () => undefined;
export const useLocalize = () => (key: string) => key;
export const useMessageScrolling = useVirtualMessageScrolling;
export const applyFontSize = () => undefined;
export function Button(props: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) {
  const { variant: _variant, ...rest } = props;
  void _variant;
  return <button {...rest} />;
}

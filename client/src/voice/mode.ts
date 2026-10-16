/** The retained internal TTS test chat; other conversations always use normal voice input. */
export const voiceRecordingTestConversationId = '3373aae9-67b0-49d8-b88f-4ef86a3cbc48';

export const isVoiceRecordingTestConversation = (conversationId?: string | null) =>
  conversationId === voiceRecordingTestConversationId;

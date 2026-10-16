import { isVoiceRecordingTestConversation, voiceRecordingTestConversationId } from './mode';

it('limits recording controls to the retained TTS conversation, regardless of URL parameters', () => {
  window.history.replaceState(null, '', '/c/new?voiceRecordingTest=1');
  expect(isVoiceRecordingTestConversation()).toBe(false);
  expect(isVoiceRecordingTestConversation('other-conversation')).toBe(false);
  expect(isVoiceRecordingTestConversation(voiceRecordingTestConversationId)).toBe(true);
  window.history.replaceState(null, '', `/c/${voiceRecordingTestConversationId}`);
  expect(isVoiceRecordingTestConversation(voiceRecordingTestConversationId)).toBe(true);
});

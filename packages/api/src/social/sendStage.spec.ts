import { SocialSendStageError, withSocialSendStage } from './sendStage';

test('identifies the failed stage without exposing upstream diagnostics', async () => {
  const operation = async () => {
    throw new Error('private content');
  };
  await expect(withSocialSendStage('enqueue', operation)).rejects.toEqual(
    new SocialSendStageError('enqueue'),
  );
});

test('preserves delivery conflicts for the existing HTTP contract', async () => {
  const conflict = new Error('conflict');
  conflict.name = 'AgentTriggerDeliveryConflictError';
  await expect(
    withSocialSendStage('enqueue', async () => {
      throw conflict;
    }),
  ).rejects.toBe(conflict);
});

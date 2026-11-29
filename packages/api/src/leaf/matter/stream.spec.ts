import { createMatterObservationStreamAdapter } from './stream';

const annotation =
  '[[LEAF_MATTER_OBSERVATION:{"kind":"intent","title":"Find a business partner","intentSummary":"Seek partnership opportunities","score":4,"boundary":"continue"}[[/LEAF_MATTER_OBSERVATION]]';

function adapter(sink: jest.Mock) {
  return createMatterObservationStreamAdapter({
    messageCreationType: 'message_creation',
    commentaryPhase: 'commentary',
    textType: 'text',
    isPrimaryAgent: (metadata) => metadata === 'primary',
    sink,
  });
}

it('keeps annotations private across chunks and flushes only visible text', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  stream.begin(
    {
      id: 'step-1',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    'primary',
  );

  expect(
    stream.transform({ id: 'step-1', delta: { content: { type: 'text', text: 'Answer. ' } } }),
  ).toMatchObject({ delta: { content: { text: 'Answer. ' } } });
  expect(
    stream.transform({
      id: 'step-1',
      delta: { content: { type: 'text', text: annotation.slice(0, 65) } },
    }),
  ).toMatchObject({ delta: { content: undefined } });
  expect(
    stream.transform({
      id: 'step-1',
      delta: { content: { type: 'text', text: annotation.slice(65) + 'Tail.' } },
    }),
  ).toMatchObject({ delta: { content: { text: 'Tail.' } } });
  expect(sink).toHaveBeenCalledWith({
    kind: 'intent',
    title: 'Find a business partner',
    intentSummary: 'Seek partnership opportunities',
    score: 4,
    boundary: 'continue',
  });
  expect(stream.finish('step-1')).toBeUndefined();
});

it('does not filter commentary or non-primary steps', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  stream.begin(
    {
      id: 'commentary',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'commentary' } },
    },
    'primary',
  );
  stream.begin(
    {
      id: 'subagent',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    'subagent',
  );

  for (const id of ['commentary', 'subagent']) {
    const result = stream.transform({ id, delta: { content: annotation } });
    expect(result.delta?.content).toBe(annotation);
  }
  expect(sink).not.toHaveBeenCalled();
});

it('preserves an incomplete marker prefix at step end without exposing partial marker bytes', () => {
  const stream = adapter(jest.fn());
  stream.begin(
    {
      id: 'step-2',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    'primary',
  );
  expect(
    stream.transform({ id: 'step-2', delta: { content: 'Safe text [[LEAF_MATTER' } }),
  ).toMatchObject({ delta: { content: 'Safe text ' } });
  expect(stream.finish('step-2')).toBeUndefined();
});

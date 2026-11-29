import { createMatterObservationStreamAdapter } from './stream';

const annotation =
  '[[LEAF_MATTER_OBSERVATION:{"kind":"intent","title":"Find a business partner","intentSummary":"Seek partnership opportunities","metaScore":4,"importanceScore":3,"boundary":"continue"}[[/LEAF_MATTER_OBSERVATION]]';

function adapter(sink: jest.Mock) {
  return createMatterObservationStreamAdapter({
    messageCreationType: 'message_creation',
    commentaryPhase: 'commentary',
    textType: 'text',
    isPrimaryAgent: (metadata) =>
      metadata === 'primary' ||
      (typeof metadata === 'object' &&
        metadata !== null &&
        'primary' in metadata &&
        metadata.primary === true),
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
    metaScore: 4,
    importanceScore: 3,
    boundary: 'continue',
  });
  expect(sink).toHaveBeenCalledTimes(1);
  expect(stream.finish('step-1')).toBeUndefined();
});

it('delivers each distinct annotation from a single assistant response to the sink', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  const metadata = { run_id: 'run-multiple', primary: true };
  stream.begin(
    {
      id: 'step-multiple',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    metadata,
  );
  const second = annotation
    .replace('Find a business partner', 'Resolve a billing complaint')
    .replace('Seek partnership opportunities', 'Resolve a disputed duplicate charge');
  const result = stream.transform(
    {
      id: 'step-multiple',
      delta: { content: `Answer. ${annotation} Also ${second} Done.` },
    },
    metadata,
  );

  expect(result.delta?.content).toBe('Answer.  Also  Done.');
  expect(JSON.stringify(result)).not.toContain('LEAF_MATTER_OBSERVATION');
  expect(sink).toHaveBeenCalledTimes(2);
  expect(stream.finish('step-multiple', 'run-multiple')).toBeUndefined();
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

it('filters message deltas when their message id differs from the run-step id', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  const metadata = { run_id: 'run-3', primary: true };
  stream.begin(
    {
      id: 'step-3',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    metadata,
  );

  const pieces = ['Answer. ', ...Array.from(annotation, (character) => character), ' Tail.'];
  const visible = pieces
    .map((text) =>
      stream.transform(
        { id: 'message-3', delta: { content: { type: 'text', text } } },
        metadata,
        'message',
      ),
    )
    .map((event) => event.delta?.content)
    .map((content) => {
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content
          .map((part) => (typeof part === 'object' && part && 'text' in part ? part.text : ''))
          .join('');
      }
      return typeof content === 'object' && content && 'text' in content ? content.text : '';
    })
    .join('');

  expect(visible).toBe('Answer.  Tail.');
  expect(visible).not.toContain('LEAF_MATTER_OBSERVATION');
  expect(sink).toHaveBeenCalledTimes(1);
  expect(sink).toHaveBeenCalledWith({
    kind: 'intent',
    title: 'Find a business partner',
    intentSummary: 'Seek partnership opportunities',
    metaScore: 4,
    importanceScore: 3,
    boundary: 'continue',
  });
  expect(stream.finish('step-3', 'run-3')).toBeUndefined();
});

it('keeps one filter across step and message delta channels', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  const metadata = { run_id: 'run-5', primary: true };
  stream.begin(
    {
      id: 'step-5',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    metadata,
  );

  const first = stream.transform(
    { id: 'step-5', delta: { content: { type: 'text', text: annotation.slice(0, 52) } } },
    metadata,
    'step',
  );
  const second = stream.transform(
    {
      id: 'message-5',
      delta: { content: { type: 'text', text: annotation.slice(52) + ' Tail.' } },
    },
    metadata,
    'message',
  );

  expect(first.delta?.content).toBeUndefined();
  expect(second.delta?.content).toMatchObject({ text: ' Tail.' });
  expect(JSON.stringify([first, second])).not.toContain('LEAF_MATTER_OBSERVATION');
  expect(sink).toHaveBeenCalledTimes(1);
  expect(stream.finish('step-5', 'run-5')).toBeUndefined();
});

it('uses the sole active primary step when a message delta has no run id', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  stream.begin(
    {
      id: 'step-4',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    'primary',
  );

  const result = stream.transform(
    { id: 'message-4', delta: { content: { type: 'text', text: annotation } } },
    undefined,
    'message',
  );

  expect(result.delta?.content).toBeUndefined();
  expect(sink).toHaveBeenCalledWith({
    kind: 'intent',
    title: 'Find a business partner',
    intentSummary: 'Seek partnership opportunities',
    metaScore: 4,
    importanceScore: 3,
    boundary: 'continue',
  });
  expect(stream.finish('step-4')).toBeUndefined();
});

it('removes an internal text-form Matter annotation from streamed answer text', () => {
  const sink = jest.fn();
  const stream = adapter(sink);
  const metadata = { run_id: 'run-text-matter', primary: true };
  stream.begin(
    {
      id: 'step-text-matter',
      stepDetails: { type: 'message_creation', message_creation: { phase: 'final' } },
    },
    metadata,
  );

  const result = stream.transform(
    {
      id: 'step-text-matter',
      delta: {
        content: {
          type: 'text',
          text: 'Visible answer.\nMatter: intent="Define Cedar launch plan" title="Project Cedar launch plan" scope=4',
        },
      },
    },
    metadata,
  );

  expect(result.delta?.content).toMatchObject({ text: 'Visible answer.\n' });
  expect(JSON.stringify(result)).not.toContain('Matter: intent=');
  expect(sink).not.toHaveBeenCalled();
  expect(stream.finish('step-text-matter', 'run-text-matter')).toBeUndefined();
});

import {
  createMatterObservationStreamFilter,
  parseMatterObservation,
  stripMatterObservation,
  stripMatterObservationMessage,
} from './observation';

const payload = {
  kind: 'intent',
  title: 'Seek a business partnership',
  intentSummary: 'Explore potential partnership opportunities',
  metaScore: 4,
  importanceScore: 2,
  boundary: 'continue',
};
const marker = `[[LEAF_MATTER_OBSERVATION:${JSON.stringify(payload)}[[/LEAF_MATTER_OBSERVATION]]`;
const secondPayload = {
  ...payload,
  title: 'Resolve a billing complaint',
  intentSummary: 'Resolve a disputed duplicate charge',
};
const secondMarker = `[[LEAF_MATTER_OBSERVATION:${JSON.stringify(secondPayload)}[[/LEAF_MATTER_OBSERVATION]]`;

it('accepts compact English observations with separate 1–5 meta and importance scores', () => {
  expect(parseMatterObservation(payload)).toEqual(payload);
  const untaggedPayload = { ...payload };
  delete (untaggedPayload as Partial<typeof payload>).kind;
  expect(parseMatterObservation(untaggedPayload)).toEqual(payload);
  expect(parseMatterObservation({ kind: 'no_intent', metaScore: 1, importanceScore: 1 })).toEqual({
    kind: 'no_intent',
    metaScore: 1,
    importanceScore: 1,
  });
  expect(
    parseMatterObservation({ kind: 'no_intent', metaScore: 2, importanceScore: 1 }),
  ).toBeNull();
  expect(parseMatterObservation({ ...payload, metaScore: 6 })).toBeNull();
  expect(parseMatterObservation({ ...payload, importanceScore: 0 })).toBeNull();
  expect(
    parseMatterObservation({
      ...payload,
      intentSummary:
        'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty one',
    }),
  ).toBeNull();
  expect(parseMatterObservation({ ...payload, intentSummary: '尋找合作機會' })).toBeNull();
  expect(parseMatterObservation({ ...payload, boundary: 'unknown' })).toBeNull();
});

it('removes the private payload from the visible completion and exposes it once', () => {
  const result = stripMatterObservation(`Answer to the user. ${marker} trailing visible text`);
  expect(result.text).toBe('Answer to the user.  trailing visible text');
  expect(result.observation).toEqual(payload);
  expect(result.observations).toEqual([payload]);
});

it('strips and returns multiple distinct observations from one response', () => {
  const result = stripMatterObservation(`Answer. ${marker} Also ${secondMarker} Done.`);
  expect(result.text).toBe('Answer.  Also  Done.');
  expect(result.observations).toEqual([payload, secondPayload]);
});

it('removes private annotations from the saved message shape', () => {
  const message = {
    text: `Answer. ${marker}`,
    content: [{ type: 'text', text: `Answer. ${marker}` }],
  };
  const result = stripMatterObservationMessage(message);
  expect(result.message.text).toBe('Answer. ');
  expect(result.message.content[0].text).toBe('Answer. ');
  expect(JSON.stringify(result.message)).not.toContain('LEAF_MATTER_OBSERVATION');
  expect(result.observation).toEqual(payload);
  expect(result.observations).toEqual([payload]);
});

it('strips a marker split across streamed chunks without losing surrounding text', () => {
  const filter = createMatterObservationStreamFilter();
  const encoded = `before${marker}after`;
  let visible = '';
  const observations: unknown[] = [];
  for (let index = 0; index < encoded.length; index += 3) {
    const result = filter.push(encoded.slice(index, index + 3));
    visible += result.text;
    observations.push(...result.observations);
  }
  visible += filter.flush();
  expect(visible).toBe('beforeafter');
  expect(observations).toEqual([payload]);
});

it('collects multiple markers across streamed chunks without leaking either annotation', () => {
  const filter = createMatterObservationStreamFilter();
  const encoded = `before${marker}middle${secondMarker}after`;
  let visible = '';
  const observations: unknown[] = [];
  for (let index = 0; index < encoded.length; index += 13) {
    const result = filter.push(encoded.slice(index, index + 13));
    visible += result.text;
    observations.push(...result.observations);
  }
  visible += filter.flush();
  expect(visible).toBe('beforemiddleafter');
  expect(observations).toEqual([payload, secondPayload]);
});

it('strips malformed or incomplete private payloads without admitting an observation', () => {
  expect(
    stripMatterObservation(`visible [[LEAF_MATTER_OBSERVATION:{bad}[[/LEAF_MATTER_OBSERVATION]]`),
  ).toEqual({
    text: 'visible ',
    observations: [],
  });
  expect(stripMatterObservation('visible [[LEAF_MATTER_OBSERVATION:{"secret":true}')).toEqual({
    text: 'visible ',
    observations: [],
  });
});

it('hides the model’s text-form Matter annotation without treating it as capture data', () => {
  const result = stripMatterObservation(
    'Visible answer.\nMatter: intent="Define Cedar launch plan" title="Project Cedar launch plan" scope=4',
  );
  expect(result).toEqual({ text: 'Visible answer.\n', observations: [] });
});

it('hides the text-form annotation across streamed chunks and preserves following answer text', () => {
  const filter = createMatterObservationStreamFilter();
  const chunks = [
    'Visible answer.\nMat',
    'ter: intent="Define Cedar launch plan" title="Project Cedar launch plan" scope=',
    '4\nStill visible.',
  ];
  let visible = '';
  for (const chunk of chunks) visible += filter.push(chunk).text;
  visible += filter.flush();
  expect(visible).toBe('Visible answer.\nStill visible.');
});

import { privateEmailRiskModelOptions } from './riskModel';

it('retains server endpoint authentication without copying chat tools, plugins or response contracts', () => {
  const configuration = { baseURL: 'https://model.example.test/v1', apiKey: 'synthetic-test-key' };
  const options = {
    model: 'test-model',
    streaming: true,
    configuration,
    tools: [{ type: 'web_search' }],
    modelKwargs: { plugins: [{ id: 'web' }], tools: [{ type: 'web_search' }] },
    response_format: { type: 'json_schema' },
    additionalModelRequestFields: { toolConfig: {} },
    includeServerSideToolInvocations: true,
  };
  expect(privateEmailRiskModelOptions(options)).toEqual({
    model: 'test-model',
    streaming: false,
    configuration,
  });
  expect(options.streaming).toBe(true);
  expect(options.modelKwargs.plugins).toEqual([{ id: 'web' }]);
  expect(options.tools).toHaveLength(1);
});

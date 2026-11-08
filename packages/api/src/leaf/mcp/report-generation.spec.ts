import type { GenericTool } from '@librechat/agents';
import {
  createLeafReportGenerationTool,
  isLeafReportGenerationConfigured,
  isLeafReportGenerationTestConfigured,
} from './report-generation';
import { discoverLeafTools } from '../../agents/leafDiscovery';

const serviceUrl = 'https://reports.example.com';
const serviceToken = 'test-report-api-token-is-at-least-thirty-two';
const jobId = '9c6d4d16-a824-4f8f-8671-c5a5f62c6400';
const input = {
  groupId: '764',
  dateFrom: '2026-10-21',
  dateTo: '2026-10-21',
  reportType: 'ai_manager_daily_operations_report',
};
const signedArtifactPath = (format: string, signature: string) =>
  `/report-artifacts/${jobId}/${format}?id_group=764&expires=1792700000&signature=${signature}`;
const markdownPath = signedArtifactPath('markdown', 'a'.repeat(64));
const pdfPath = signedArtifactPath('pdf', 'b'.repeat(64));

test('requires a secure API URL and bearer token to install the runtime tool', () => {
  expect(
    isLeafReportGenerationConfigured({
      serviceUrl: 'http://54.218.143.104:8081',
    }),
  ).toBe(false);
  expect(isLeafReportGenerationConfigured({ serviceUrl, serviceToken })).toBe(true);
  expect(isLeafReportGenerationConfigured({ serviceUrl, serviceToken: 'short' })).toBe(false);
  expect(
    isLeafReportGenerationConfigured({
      serviceUrl: 'https://reports.example.com/path',
      serviceToken,
    }),
  ).toBe(false);
});

test('allows the HTTP test-console adapter only for its exact origin and explicit non-production opt-in', () => {
  const enabled = {
    serviceUrl: 'http://54.218.143.104:8081',
    enabled: true,
  };
  expect(isLeafReportGenerationTestConfigured(enabled)).toBe(false);
  expect(isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'development' })).toBe(true);
  expect(isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'test' })).toBe(true);
  expect(isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'production' })).toBe(false);
  expect(
    isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'production', localOnly: true }),
  ).toBe(true);
  expect(
    isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'production', localOnly: false }),
  ).toBe(false);
  expect(isLeafReportGenerationTestConfigured({ ...enabled, nodeEnv: 'staging' })).toBe(false);
  expect(isLeafReportGenerationTestConfigured({ ...enabled, enabled: false })).toBe(false);
  expect(
    isLeafReportGenerationTestConfigured({
      ...enabled,
      serviceUrl: 'http://54.218.143.104:8082',
    }),
  ).toBe(false);
  expect(
    isLeafReportGenerationTestConfigured({
      ...enabled,
      serviceUrl: 'http://reports.example.com:8081',
    }),
  ).toBe(false);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function secureJobResponse(
  responseJobId: string,
  status: string,
  extra: Record<string, unknown> = {},
): Response {
  return jsonResponse({ job_id: responseJobId, status, id_group: input.groupId, ...extra });
}

function mockFetch(): jest.MockedFunction<typeof fetch> {
  return jest.fn() as unknown as jest.MockedFunction<typeof fetch>;
}

test('returns source Markdown and signed PDF and Markdown links', async () => {
  const authorize = jest.fn(async () => {});
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        report_type: 'daily_property_operations',
        artifact_urls: { markdown: markdownPath, pdf: pdfPath },
      }),
    )
    .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, authorize, fetchMock);

  const result = JSON.parse(await tool.invoke(input));

  expect(authorize).toHaveBeenCalledWith('764');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(String(fetchMock.mock.calls[0][0])).toBe(`${serviceUrl}/report-jobs`);
  expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: `Bearer ${serviceToken}`,
  });
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    id_group: '764',
    date_from: '2026-10-21',
    date_to: '2026-10-21',
    report_type: 'ai_manager_daily_operations_report',
    callback_enabled: false,
    options: { disable_s3: true },
  });
  expect(String(fetchMock.mock.calls[1][0])).toBe(
    `${serviceUrl}/report-jobs/${jobId}?id_group=764`,
  );
  expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({
    Authorization: `Bearer ${serviceToken}`,
  });
  expect(String(fetchMock.mock.calls[2][0])).toBe(`${serviceUrl}${markdownPath}`);
  expect(result).toEqual({
    success: true,
    jobId,
    status: 'succeeded',
    reportType: 'daily_property_operations',
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    markdown: '# Daily report',
    markdownUrl: `${serviceUrl}${markdownPath}`,
    pdfUrl: `${serviceUrl}${pdfPath}`,
  });
});

test('exposes the report tool through LEAF tool discovery without executing it', async () => {
  const tool = createLeafReportGenerationTool(
    serviceUrl,
    serviceToken,
    async () => {},
    mockFetch(),
  );
  const discovery = discoverLeafTools([tool as GenericTool]);

  expect(discovery.deferred).toBe(true);
  expect(discovery.registry.get('leaf_generate_report')).toMatchObject({
    name: 'leaf_generate_report',
    defer_loading: true,
    allowed_callers: ['direct'],
  });
  const search = discovery.tools.find((candidate) => candidate.name === 'tool_search');
  expect(search).toBeDefined();
  expect(
    JSON.stringify(await search!.invoke({ query: 'create daily weekly or monthly report' })),
  ).toContain('leaf_generate_report');
});

test.each([
  'hillcrest_monthly_management_summary',
  'hillcrest_monthly_complete_operations_report',
] as const)('sends the explicit %s production report type', async (reportType) => {
  const monthlyInput = {
    groupId: '764',
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    reportType,
  };
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        report_type: reportType,
        artifact_urls: { markdown: markdownPath, pdf: pdfPath },
      }),
    )
    .mockResolvedValueOnce(new Response('# Monthly report', { status: 200 }));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(monthlyInput))).toMatchObject({
    success: true,
    reportType,
  });
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
    id_group: '764',
    date_from: '2026-10-01',
    date_to: '2026-10-31',
    report_type: reportType,
  });
});

test.each([
  {
    name: 'a different Group',
    value: { ...input, groupId: '765', reportType: 'hillcrest_monthly_complete_operations_report' },
  },
  {
    name: 'a partial month',
    value: {
      ...input,
      dateFrom: '2026-10-02',
      reportType: 'hillcrest_monthly_complete_operations_report',
    },
  },
])('rejects a Hillcrest monthly report for $name before calling the API', async ({ value }) => {
  const fetchMock = mockFetch();
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  await expect(tool.invoke(value)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('rejects a created report job bound to a different Group', async () => {
  const fetchMock = mockFetch().mockResolvedValueOnce(
    jsonResponse({ job_id: jobId, status: 'queued', id_group: '999' }),
  );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    code: 'REPORT_GROUP_ID_MISMATCH',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('uses the HTTP test-console contract only when explicitly enabled', async () => {
  const testUrl = 'http://54.218.143.104:8081';
  const authorize = jest.fn(async () => {});
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
        report_type: 'ai_manager_daily_operations_report',
        report_period: '2026-10-31',
        markdown_file_url: `/report-generation/jobs/${jobId}/file?format=md`,
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    )
    .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
  const tool = createLeafReportGenerationTool(testUrl, undefined, authorize, fetchMock, {
    allowInsecureTestApi: true,
  });

  const result = JSON.parse(await tool.invoke(input));

  expect(authorize).toHaveBeenCalledWith('764');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(String(fetchMock.mock.calls[0][0])).toBe(`${testUrl}/report-generation/jobs`);
  expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    id_group: 764,
    date_from: input.dateFrom,
    date_to: input.dateTo,
  });
  expect(String(fetchMock.mock.calls[1][0])).toBe(`${testUrl}/report-generation/jobs/${jobId}`);
  expect(String(fetchMock.mock.calls[2][0])).toBe(
    `${testUrl}/report-generation/jobs/${jobId}/file?format=md`,
  );
  expect(result).toMatchObject({
    success: true,
    reportType: 'ai_manager_daily_operations_report',
    reportPeriod: '2026-10-31',
    markdown: '# Daily report',
    markdownUrl: `${testUrl}/report-generation/jobs/${jobId}/file?format=md`,
    pdfUrl: `${testUrl}/report-generation/jobs/${jobId}/file?format=pdf`,
  });
});

test('continues polling a test-console job before its artifact links are available', async () => {
  const testUrl = 'http://54.218.143.104:8081';
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'running',
        markdown_file_url: null,
        pdf_file_url: null,
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
        report_type: 'ai_manager_daily_operations_report',
        report_period: '2026-10-31',
        markdown_file_url: `/report-generation/jobs/${jobId}/file?format=md`,
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    )
    .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
  const tool = createLeafReportGenerationTool(testUrl, undefined, async () => {}, fetchMock, {
    allowInsecureTestApi: true,
  });

  const result = JSON.parse(await tool.invoke(input));

  expect(result).toMatchObject({ success: true, markdown: '# Daily report' });
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

test('fails closed when a succeeded test-console job has no artifact links', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'succeeded' }));
  const tool = createLeafReportGenerationTool(
    'http://54.218.143.104:8081',
    undefined,
    async () => {},
    fetchMock,
    { allowInsecureTestApi: true },
  );

  const result = JSON.parse(await tool.invoke(input));

  expect(result).toMatchObject({ success: false, code: 'REPORT_ARTIFACTS_UNAVAILABLE' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('rejects a test-console result whose source-selected report type differs from the request', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
        report_type: 'ai_manager_weekly_operations_report',
        markdown_file_url: `/report-generation/jobs/${jobId}/file?format=md`,
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    );
  const tool = createLeafReportGenerationTool(
    'http://54.218.143.104:8081',
    undefined,
    async () => {},
    fetchMock,
    { allowInsecureTestApi: true },
  );

  expect(JSON.parse(await tool.invoke(input))).toMatchObject({
    success: false,
    code: 'REPORT_TYPE_MISMATCH',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('fails closed when the test-console status response belongs to a different job', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: '09676cb0-f761-4bdd-a283-12cc98a47e1e',
        status: 'succeeded',
        report_type: 'ai_manager_daily_operations_report',
        markdown_file_url: `/report-generation/jobs/${jobId}/file?format=md`,
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    );
  const tool = createLeafReportGenerationTool(
    'http://54.218.143.104:8081',
    undefined,
    async () => {},
    fetchMock,
    { allowInsecureTestApi: true },
  );

  const result = JSON.parse(await tool.invoke(input));

  expect(result).toMatchObject({ success: false, code: 'REPORT_JOB_ID_MISMATCH' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each([
  {
    name: 'daily',
    dateFrom: '2026-10-31',
    dateTo: '2026-10-31',
    reportType: 'ai_manager_daily_operations_report',
  },
  {
    name: 'weekly',
    dateFrom: '2026-10-25',
    dateTo: '2026-10-31',
    reportType: 'ai_manager_weekly_operations_report',
  },
  {
    name: 'monthly',
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    reportType: 'hillcrest_monthly_complete_operations_report',
  },
])('passes $name report ranges through the source API unchanged', async (range) => {
  const testUrl = 'http://54.218.143.104:8081';
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({
      job_id: jobId,
      status: 'queued',
      report_type: range.reportType,
    }))
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
        report_type: range.reportType,
        report_period: `${range.dateFrom}..${range.dateTo}`,
        markdown_file_url: `/report-generation/jobs/${jobId}/file?format=md`,
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    )
    .mockResolvedValueOnce(new Response('# Source report', { status: 200 }));
  const tool = createLeafReportGenerationTool(testUrl, undefined, async () => {}, fetchMock, {
    allowInsecureTestApi: true,
  });

  const result = JSON.parse(
    await tool.invoke({
      groupId: '764',
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      reportType: range.reportType,
    }),
  );

  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    id_group: 764,
    date_from: range.dateFrom,
    date_to: range.dateTo,
  });
  expect(result).toMatchObject({ success: true, reportType: range.reportType });
});

test('reads Markdown artifacts split across response chunks', async () => {
  const authorize = jest.fn(async () => {});
  const chunks = ['# Dai', 'ly report'].map((value) => new TextEncoder().encode(value));
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        artifact_urls: { markdown: markdownPath, pdf: pdfPath },
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            chunks.forEach((chunk) => controller.enqueue(chunk));
            controller.close();
          },
        }),
        { status: 200 },
      ),
    );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, authorize, fetchMock);

  const result = JSON.parse(await tool.invoke(input));
  expect(result.success).toBe(true);
  expect(result.markdown).toBe('# Daily report');
});

test('cancels an oversized chunked Markdown artifact and reports failure', async () => {
  let cancelled = false;
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        artifact_urls: { markdown: markdownPath, pdf: pdfPath },
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(1024 * 1024));
            controller.enqueue(new Uint8Array(1024 * 1024 + 1));
            controller.enqueue(new TextEncoder().encode('unread remainder'));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200 },
      ),
    );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  const result = JSON.parse(await tool.invoke(input));
  expect(result).toEqual({
    success: false,
    jobId,
    code: 'REPORT_MARKDOWN_TOO_LARGE',
  });
  expect(cancelled).toBe(true);
});

test('does not call the report service when Group authorization fails', async () => {
  const fetchMock = mockFetch();
  const tool = createLeafReportGenerationTool(
    serviceUrl,
    serviceToken,
    async () => {
      throw new Error('denied');
    },
    fetchMock,
  );

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    code: 'REPORT_ACCESS_DENIED',
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  ['network failure', () => new TypeError('fetch failed')],
  ['request abort', () => new DOMException('aborted', 'AbortError')],
  ['request timeout', () => new DOMException('timed out', 'TimeoutError')],
])(
  'retries a transient status read %s without creating another report job',
  async (_name, error) => {
    const fetchMock = mockFetch()
      .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
      .mockRejectedValueOnce(error())
      .mockResolvedValueOnce(
        secureJobResponse(jobId, 'succeeded', {
          report_type: 'daily_property_operations',
          artifact_urls: { markdown: markdownPath, pdf: pdfPath },
        }),
      )
      .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
    const tool = createLeafReportGenerationTool(
      serviceUrl,
      serviceToken,
      async () => {},
      fetchMock,
    );

    expect(JSON.parse(await tool.invoke(input))).toMatchObject({ success: true, jobId });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map((call) => call[1]?.method)).toEqual([
      'POST',
      'GET',
      'GET',
      'GET',
    ]);
    expect(String(fetchMock.mock.calls[1][0])).toBe(String(fetchMock.mock.calls[2][0]));
  },
);

test.each([408, 425, 429, 500, 503])(
  'retries a temporary report status HTTP %i response',
  async (statusCode) => {
    const fetchMock = mockFetch()
      .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
      .mockResolvedValueOnce(new Response('{}', { status: statusCode }))
      .mockResolvedValueOnce(
        secureJobResponse(jobId, 'succeeded', {
          report_type: 'daily_property_operations',
          artifact_urls: { markdown: markdownPath, pdf: pdfPath },
        }),
      )
      .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
    const tool = createLeafReportGenerationTool(
      serviceUrl,
      serviceToken,
      async () => {},
      fetchMock,
    );

    expect(JSON.parse(await tool.invoke(input))).toMatchObject({ success: true, jobId });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map((call) => call[1]?.method)).toEqual([
      'POST',
      'GET',
      'GET',
      'GET',
    ]);
  },
);

test.each([400, 401, 403, 404])(
  'does not retry a permanent report status HTTP %i response',
  async (statusCode) => {
    const fetchMock = mockFetch()
      .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
      .mockResolvedValueOnce(new Response('{}', { status: statusCode }));
    const tool = createLeafReportGenerationTool(
      serviceUrl,
      serviceToken,
      async () => {},
      fetchMock,
    );

    expect(JSON.parse(await tool.invoke(input))).toMatchObject({
      success: false,
      jobId,
      code: 'REPORT_API_RESPONSE_FAILED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);

test('stops after the bounded status-read retry attempts', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockRejectedValueOnce(new TypeError('fetch failed'));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toMatchObject({
    success: false,
    jobId,
    code: 'REPORT_JOB_STATUS_UNKNOWN',
  });
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(fetchMock.mock.calls.map((call) => call[1]?.method)).toEqual([
    'POST',
    'GET',
    'GET',
    'GET',
  ]);
});

test('reports a failed job without returning artifact links', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(secureJobResponse(jobId, 'failed'));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    code: 'REPORT_JOB_FAILED',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('rejects a polled job whose ID differs from the created job', async () => {
  const otherJobId = '8c6d4d16-a824-4f8f-8671-c5a5f62c6401';
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(secureJobResponse(otherJobId, 'succeeded'));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    code: 'REPORT_JOB_ID_MISMATCH',
  });
});

test('rejects a polled report job bound to a different Group', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(secureJobResponse(jobId, 'succeeded', { id_group: '999' }));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    code: 'REPORT_GROUP_ID_MISMATCH',
  });
  expect(String(fetchMock.mock.calls[1][0])).toBe(
    `${serviceUrl}/report-jobs/${jobId}?id_group=764`,
  );
});

test('does not report success when a succeeded job has no signed artifacts', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(secureJobResponse(jobId, 'succeeded'));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    status: 'succeeded',
    code: 'REPORT_ARTIFACTS_UNAVAILABLE',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('treats explicitly null signed artifacts as unavailable', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(secureJobResponse(jobId, 'succeeded', { artifact_urls: null }));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    status: 'succeeded',
    code: 'REPORT_ARTIFACTS_UNAVAILABLE',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('treats a partially available signed artifact set as unavailable', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        artifact_urls: { markdown: markdownPath },
      }),
    );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    status: 'succeeded',
    code: 'REPORT_ARTIFACTS_UNAVAILABLE',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('does not follow report artifact URLs outside the configured service origin', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        artifact_urls: {
          markdown: `https://attacker.example${markdownPath}`,
          pdf: pdfPath,
        },
      }),
    );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    status: 'succeeded',
    code: 'REPORT_ARTIFACT_URL_INVALID',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('rejects signed report artifact URLs scoped to a different Group', async () => {
  const otherGroupMarkdown = markdownPath.replace('id_group=764', 'id_group=999');
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(secureJobResponse(jobId, 'queued'))
    .mockResolvedValueOnce(
      secureJobResponse(jobId, 'succeeded', {
        artifact_urls: { markdown: otherGroupMarkdown, pdf: pdfPath },
      }),
    );
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    status: 'succeeded',
    code: 'REPORT_ARTIFACT_URL_INVALID',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('validates dates before making a report request', async () => {
  const fetchMock = mockFetch();
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  await expect(
    tool.invoke({ ...input, dateFrom: '2026-10-22', dateTo: '2026-10-21' }),
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('requires HTTPS and a service token of at least 32 characters', () => {
  expect(() =>
    createLeafReportGenerationTool('http://reports.example.com', serviceToken, async () => {}),
  ).toThrow('REPORT_API_URL_INVALID');
  expect(() =>
    createLeafReportGenerationTool(`${serviceUrl}/api`, serviceToken, async () => {}),
  ).toThrow('REPORT_API_URL_INVALID');
  expect(() => createLeafReportGenerationTool(serviceUrl, 'short', async () => {})).toThrow(
    'REPORT_API_TOKEN_NOT_CONFIGURED',
  );
});

test('restricts insecure test mode to the documented test host and port', () => {
  expect(() =>
    createLeafReportGenerationTool(
      'http://reports.example.com:8081',
      undefined,
      async () => {},
      fetch,
      { allowInsecureTestApi: true },
    ),
  ).toThrow('REPORT_API_URL_INVALID');
});

test('rejects source artifact links outside the job and expected format', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
        markdown_file_url: 'https://example.com/report.md',
        pdf_file_url: `/report-generation/jobs/${jobId}/file?format=pdf`,
      }),
    );
  const tool = createLeafReportGenerationTool(
    'http://54.218.143.104:8081',
    undefined,
    async () => {},
    fetchMock,
    { allowInsecureTestApi: true },
  );

  const result = JSON.parse(await tool.invoke(input));

  expect(result).toMatchObject({ success: false, code: 'REPORT_ARTIFACT_URL_INVALID' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

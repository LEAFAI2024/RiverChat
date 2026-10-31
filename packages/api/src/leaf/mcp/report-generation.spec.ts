import {
  createLeafReportGenerationTool,
  isLeafReportGenerationConfigured,
} from './report-generation';

const serviceUrl = 'https://reports.example.com';
const serviceToken = 'test-report-api-token-is-at-least-thirty-two';
const jobId = '9c6d4d16-a824-4f8f-8671-c5a5f62c6400';
const input = {
  groupId: '764',
  dateFrom: '2026-10-21',
  dateTo: '2026-10-21',
};
const markdownPath = `/report-artifacts/${jobId}/markdown?expires=1792700000&signature=${'a'.repeat(64)}`;
const pdfPath = `/report-artifacts/${jobId}/pdf?expires=1792700000&signature=${'b'.repeat(64)}`;

test('requires both the secured API URL and bearer token to install the assistant runtime tool', () => {
  expect(
    isLeafReportGenerationConfigured({
      serviceUrl: 'http://54.218.143.104:8081',
    }),
  ).toBe(false);
  expect(isLeafReportGenerationConfigured({ serviceUrl, serviceToken })).toBe(true);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(): jest.MockedFunction<typeof fetch> {
  return jest.fn() as unknown as jest.MockedFunction<typeof fetch>;
}

test('creates, polls, and returns the source Markdown plus signed PDF and Markdown links', async () => {
  const authorize = jest.fn(async () => {});
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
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
  });
  expect(String(fetchMock.mock.calls[1][0])).toBe(`${serviceUrl}/report-jobs/${jobId}`);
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

test('uses the documented temporary HTTP test-console contract only when explicitly enabled', async () => {
  const testUrl = 'http://54.218.143.104:8081';
  const authorize = jest.fn(async () => {});
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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

test('fails closed when the test-console status response belongs to a different job', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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
    await tool.invoke({ groupId: '764', dateFrom: range.dateFrom, dateTo: range.dateTo }),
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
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

test('reports a failed job without returning artifact links', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'failed' }));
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(jsonResponse({ job_id: otherJobId, status: 'succeeded' }));
  const tool = createLeafReportGenerationTool(serviceUrl, serviceToken, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId,
    code: 'REPORT_JOB_ID_MISMATCH',
  });
});

test('does not report success when a succeeded job has no signed artifacts', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'succeeded' }));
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: jobId,
        status: 'succeeded',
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
    .mockResolvedValueOnce(jsonResponse({ job_id: jobId, status: 'queued' }))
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

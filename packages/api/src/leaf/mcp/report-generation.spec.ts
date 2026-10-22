import { createLeafReportGenerationTool } from './report-generation';

const serviceUrl = 'http://54.218.143.104:8081';
const input = {
  groupId: '764',
  dateFrom: '2026-10-21',
  dateTo: '2026-10-21',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(): jest.MockedFunction<typeof fetch> {
  return jest.fn() as unknown as jest.MockedFunction<typeof fetch>;
}

test('creates, waits for, and returns the source Markdown and PDF links for an authorized Group', async () => {
  const authorize = jest.fn(async () => {});
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(
      jsonResponse({
        job_id: 'report-1',
        status: 'queued',
        report_type: 'ai_manager_daily_operations_report',
        report_period: 'daily',
      }),
    )
    .mockResolvedValueOnce(jsonResponse({ job_id: 'report-1', status: 'succeeded' }))
    .mockResolvedValueOnce(new Response('# Daily report', { status: 200 }));
  const tool = createLeafReportGenerationTool(serviceUrl, authorize, fetchMock);

  const result = JSON.parse(await tool.invoke(input));

  expect(authorize).toHaveBeenCalledWith('764');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(String(fetchMock.mock.calls[0][0])).toBe(`${serviceUrl}/report-generation/jobs`);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    id_group: 764,
    date_from: '2026-10-21',
    date_to: '2026-10-21',
  });
  expect(result).toEqual({
    success: true,
    jobId: 'report-1',
    status: 'succeeded',
    reportType: 'ai_manager_daily_operations_report',
    reportPeriod: 'daily',
    markdown: '# Daily report',
    markdownUrl: `${serviceUrl}/report-generation/jobs/report-1/file?format=md`,
    pdfUrl: `${serviceUrl}/report-generation/jobs/report-1/file?format=pdf`,
  });
});

test('does not call the external service when Group authorization fails', async () => {
  const fetchMock = mockFetch();
  const tool = createLeafReportGenerationTool(
    serviceUrl,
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

test('reports a failed job and does not fetch a report artifact', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: 'report-2', status: 'queued' }))
    .mockResolvedValueOnce(jsonResponse({ job_id: 'report-2', status: 'failed' }));
  const tool = createLeafReportGenerationTool(serviceUrl, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId: 'report-2',
    code: 'REPORT_JOB_FAILED',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('rejects an API response whose polled job ID differs from the created job', async () => {
  const fetchMock = mockFetch()
    .mockResolvedValueOnce(jsonResponse({ job_id: 'report-3', status: 'queued' }))
    .mockResolvedValueOnce(jsonResponse({ job_id: 'other-job', status: 'succeeded' }));
  const tool = createLeafReportGenerationTool(serviceUrl, async () => {}, fetchMock);

  expect(JSON.parse(await tool.invoke(input))).toEqual({
    success: false,
    jobId: 'report-3',
    code: 'REPORT_JOB_ID_MISMATCH',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('validates date ranges before making an API request', async () => {
  const fetchMock = mockFetch();
  const tool = createLeafReportGenerationTool(serviceUrl, async () => {}, fetchMock);

  await expect(
    tool.invoke({ ...input, dateFrom: '2026-10-22', dateTo: '2026-10-21' }),
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('rejects unencrypted, non-documented report API destinations', () => {
  expect(() =>
    createLeafReportGenerationTool('http://reports.example.com', async () => {}),
  ).toThrow('REPORT_API_URL_INVALID');
  expect(() =>
    createLeafReportGenerationTool('https://reports.example.com/api', async () => {}),
  ).toThrow('REPORT_API_URL_INVALID');
});

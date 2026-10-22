import { z } from 'zod';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';

const reportInput = z
  .object({
    groupId: z
      .string()
      .regex(/^[1-9]\d*$/)
      .refine((value) => Number.isSafeInteger(Number(value))),
    dateFrom: z.string().date(),
    dateTo: z.string().date(),
    reportPrompt: z.string().optional(),
  })
  .strict()
  .refine((value) => value.dateFrom <= value.dateTo, {
    message: 'dateTo must be on or after dateFrom',
    path: ['dateTo'],
  });

const jobCreation = z.object({
  job_id: z.string().min(1),
  status: z.string().min(1),
  report_type: z.string().optional(),
  report_period: z.string().optional(),
});

const jobStatus = z.object({
  job_id: z.string().min(1),
  status: z.string().min(1),
  error: z.string().optional(),
});

const pollIntervalMs = 3000;
const maxPollDurationMs = 310_000;
const maxMarkdownBytes = 2 * 1024 * 1024;

export class ReportGenerationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ReportGenerationError';
  }
}

function reportServiceOrigin(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ReportGenerationError('REPORT_API_URL_INVALID');
  }
  const documentedTestService = url.protocol === 'http:' && url.host === '54.218.143.104:8081';
  if (
    (url.protocol !== 'https:' && !documentedTestService) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new ReportGenerationError('REPORT_API_URL_INVALID');
  }
  return url;
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      throw new ReportGenerationError('REPORT_API_RESPONSE_FAILED');
    }
    throw new ReportGenerationError('REPORT_API_RESPONSE_FAILED');
  }
  try {
    return await response.json();
  } catch {
    throw new ReportGenerationError('REPORT_API_RESPONSE_INVALID');
  }
}

function reportLinks(origin: URL, jobId: string) {
  const jobPath = `/report-generation/jobs/${encodeURIComponent(jobId)}/file`;
  return {
    pdfUrl: new URL(`${jobPath}?format=pdf`, origin).toString(),
    markdownUrl: new URL(`${jobPath}?format=md`, origin).toString(),
  };
}

export function createLeafReportGenerationTool(
  serviceUrl: string,
  authorizeGroup: (groupId: string) => Promise<void>,
  fetchImpl: typeof fetch = fetch,
): DynamicStructuredTool {
  const origin = reportServiceOrigin(serviceUrl);
  return new DynamicStructuredTool({
    name: 'leaf_generate_report',
    description:
      'Generate a Daily, Weekly, or supported Monthly report for the currently authorized Group. Waits for the report job to finish and returns its Markdown content plus PDF and Markdown links. Specify inclusive ISO dates (YYYY-MM-DD).',
    schema: reportInput,
    func: async ({ groupId, dateFrom, dateTo, reportPrompt }) => {
      try {
        await authorizeGroup(groupId);
      } catch {
        return JSON.stringify({ success: false, code: 'REPORT_ACCESS_DENIED' });
      }

      let created: z.infer<typeof jobCreation>;
      try {
        const response = await fetchImpl(new URL('/report-generation/jobs', origin), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            id_group: Number(groupId),
            date_from: dateFrom,
            date_to: dateTo,
            ...(reportPrompt === undefined ? {} : { report_prompt: reportPrompt }),
          }),
        });
        created = jobCreation.parse(await responseJson(response));
      } catch (error) {
        return JSON.stringify({
          success: false,
          code: error instanceof ReportGenerationError ? error.code : 'REPORT_JOB_OUTCOME_UNKNOWN',
        });
      }

      const deadline = Date.now() + maxPollDurationMs;
      let status: z.infer<typeof jobStatus> | undefined;
      while (Date.now() < deadline) {
        try {
          const response = await fetchImpl(
            new URL(`/report-generation/jobs/${encodeURIComponent(created.job_id)}`, origin),
            {
              method: 'GET',
              redirect: 'error',
              signal: AbortSignal.timeout(15_000),
              headers: { Accept: 'application/json' },
            },
          );
          status = jobStatus.parse(await responseJson(response));
        } catch (error) {
          return JSON.stringify({
            success: false,
            jobId: created.job_id,
            code: error instanceof ReportGenerationError ? error.code : 'REPORT_JOB_STATUS_UNKNOWN',
          });
        }

        if (status.job_id !== created.job_id)
          return JSON.stringify({
            success: false,
            jobId: created.job_id,
            code: 'REPORT_JOB_ID_MISMATCH',
          });
        if (status.status === 'succeeded') break;
        if (status.status === 'failed')
          return JSON.stringify({
            success: false,
            jobId: created.job_id,
            code: 'REPORT_JOB_FAILED',
          });
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }

      if (!status || status.status !== 'succeeded')
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          status: status?.status ?? created.status,
          code: 'REPORT_JOB_WAIT_TIMEOUT',
        });

      const { markdownUrl, pdfUrl } = reportLinks(origin, created.job_id);
      try {
        const response = await fetchImpl(markdownUrl, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { Accept: 'text/markdown, text/plain' },
        });
        if (!response.ok) {
          try {
            await response.body?.cancel();
          } catch {
            throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
          }
          throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
        }
        const markdown = await response.text();
        if (Buffer.byteLength(markdown, 'utf8') > maxMarkdownBytes)
          throw new ReportGenerationError('REPORT_MARKDOWN_TOO_LARGE');
        return JSON.stringify({
          success: true,
          jobId: created.job_id,
          status: status.status,
          reportType: created.report_type,
          reportPeriod: created.report_period,
          markdown,
          markdownUrl,
          pdfUrl,
        });
      } catch (error) {
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          code:
            error instanceof ReportGenerationError ? error.code : 'REPORT_MARKDOWN_FETCH_FAILED',
        });
      }
    },
  });
}

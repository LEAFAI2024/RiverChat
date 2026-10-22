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
  })
  .strict()
  .refine((value) => value.dateFrom <= value.dateTo, {
    message: 'dateTo must be on or after dateFrom',
    path: ['dateTo'],
  });

const jobCreation = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
});

const jobStatus = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
  report_type: z.string().optional(),
  artifact_urls: z
    .object({ markdown: z.string().min(1), pdf: z.string().min(1) })
    .optional(),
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
  if (
    url.protocol !== 'https:' ||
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

function artifactUrl(origin: URL, path: string, jobId: string): string {
  let resolved: URL;
  try {
    resolved = new URL(path, origin);
  } catch {
    throw new ReportGenerationError('REPORT_ARTIFACT_URL_INVALID');
  }
  if (
    resolved.origin !== origin.origin ||
    resolved.username ||
    resolved.password ||
    (resolved.pathname !== `/report-artifacts/${jobId}/markdown` &&
      resolved.pathname !== `/report-artifacts/${jobId}/pdf`) ||
    !resolved.searchParams.has('expires') ||
    !resolved.searchParams.has('signature')
  ) {
    throw new ReportGenerationError('REPORT_ARTIFACT_URL_INVALID');
  }
  return resolved.toString();
}

async function readMarkdown(response: Response): Promise<string> {
  if (!response.body) throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      totalBytes += part.value.byteLength;
      if (totalBytes > maxMarkdownBytes) {
        try {
          await reader.cancel();
        } catch {
          throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
        }
        throw new ReportGenerationError('REPORT_MARKDOWN_TOO_LARGE');
      }
      chunks.push(part.value);
    }
  } catch (error) {
    if (error instanceof ReportGenerationError) throw error;
    throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createLeafReportGenerationTool(
  serviceUrl: string,
  serviceToken: string,
  authorizeGroup: (groupId: string) => Promise<void>,
  fetchImpl: typeof fetch = fetch,
): DynamicStructuredTool {
  const origin = reportServiceOrigin(serviceUrl);
  if (serviceToken.trim().length < 32)
    throw new ReportGenerationError('REPORT_API_TOKEN_NOT_CONFIGURED');
  const headers = {
    Authorization: `Bearer ${serviceToken}`,
    Accept: 'application/json',
  };

  return new DynamicStructuredTool({
    name: 'leaf_generate_report',
    description:
      'Generate a report for a Group the current user is authorized to access. Provide inclusive ISO dates (YYYY-MM-DD). Returns the report Markdown and short-lived PDF and Markdown links.',
    schema: reportInput,
    func: async ({ groupId, dateFrom, dateTo }) => {
      try {
        await authorizeGroup(groupId);
      } catch {
        return JSON.stringify({ success: false, code: 'REPORT_ACCESS_DENIED' });
      }

      let created: z.infer<typeof jobCreation>;
      try {
        const response = await fetchImpl(new URL('/report-jobs', origin), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id_group: groupId,
            date_from: dateFrom,
            date_to: dateTo,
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
            new URL(`/report-jobs/${encodeURIComponent(created.job_id)}`, origin),
            {
              method: 'GET',
              redirect: 'error',
              signal: AbortSignal.timeout(15_000),
              headers,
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

      if (!status || status.status !== 'succeeded' || !status.artifact_urls) {
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          status: status?.status ?? created.status,
          code:
            status?.status === 'succeeded'
              ? 'REPORT_ARTIFACTS_UNAVAILABLE'
              : 'REPORT_JOB_WAIT_TIMEOUT',
        });
      }

      let markdownUrl: string;
      let pdfUrl: string;
      try {
        markdownUrl = artifactUrl(origin, status.artifact_urls.markdown, created.job_id);
        pdfUrl = artifactUrl(origin, status.artifact_urls.pdf, created.job_id);
        if (
          new URL(markdownUrl).pathname !== `/report-artifacts/${created.job_id}/markdown` ||
          new URL(pdfUrl).pathname !== `/report-artifacts/${created.job_id}/pdf`
        ) {
          throw new ReportGenerationError('REPORT_ARTIFACT_URL_INVALID');
        }
      } catch (error) {
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          code: error instanceof ReportGenerationError ? error.code : 'REPORT_ARTIFACT_URL_INVALID',
        });
      }

      try {
        const response = await fetchImpl(markdownUrl, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { Accept: 'text/markdown' },
        });
        if (!response.ok) {
          try {
            await response.body?.cancel();
          } catch {
            throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
          }
          throw new ReportGenerationError('REPORT_MARKDOWN_FETCH_FAILED');
        }
        const markdown = await readMarkdown(response);
        return JSON.stringify({
          success: true,
          jobId: created.job_id,
          status: status.status,
          reportType: status.report_type,
          dateFrom,
          dateTo,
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

import { z } from 'zod';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';

const reportTypes = [
  'ai_manager_daily_operations_report',
  'ai_manager_weekly_operations_report',
  'hillcrest_monthly_management_summary',
  'hillcrest_monthly_complete_operations_report',
] as const;

const monthlyReportTypes = new Set<string>([
  'hillcrest_monthly_management_summary',
  'hillcrest_monthly_complete_operations_report',
]);

function isFullCalendarMonth(dateFrom: string, dateTo: string): boolean {
  const [year, month, day] = dateFrom.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return day === 1 && dateTo === lastDay;
}

const createReportInput = <T extends readonly [string, ...string[]]>(availableReportTypes: T) =>
  z
    .object({
      groupId: z
        .string()
        .regex(/^[1-9]\d*$/)
        .refine((value) => Number.isSafeInteger(Number(value))),
      dateFrom: z.string().date(),
      dateTo: z.string().date(),
      reportType: z.enum(availableReportTypes),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.dateFrom > value.dateTo) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'dateTo must be on or after dateFrom',
          path: ['dateTo'],
        });
      }
      if (monthlyReportTypes.has(String(value.reportType))) {
        if (value.groupId !== '764') {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Hillcrest monthly reports are available only for Group 764',
            path: ['groupId'],
          });
        }
        if (!isFullCalendarMonth(value.dateFrom, value.dateTo)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Hillcrest monthly reports require an exact calendar month',
            path: ['dateTo'],
          });
        }
      }
      const inclusiveDays =
        (Date.parse(`${value.dateTo}T00:00:00Z`) - Date.parse(`${value.dateFrom}T00:00:00Z`)) /
          86_400_000 +
        1;
      if (value.reportType === 'ai_manager_daily_operations_report' && inclusiveDays !== 1) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Daily reports require exactly one calendar day',
          path: ['dateTo'],
        });
      }
      if (
        value.reportType === 'ai_manager_weekly_operations_report' &&
        (inclusiveDays < 2 || inclusiveDays > 7)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Weekly reports require a date range of two to seven days',
          path: ['dateTo'],
        });
      }
    });

const reportInput = createReportInput(reportTypes);
export const sourceApiReportInput = createReportInput([
  'ai_manager_daily_operations_report',
  'ai_manager_weekly_operations_report',
  'hillcrest_monthly_complete_operations_report',
]);

const jobCreation = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
  id_group: z.string().regex(/^[1-9]\d*$/),
});

const jobStatus = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
  id_group: z.string().regex(/^[1-9]\d*$/),
  report_type: z.string().optional(),
  artifact_urls: z
    .object({
      markdown: z.string().min(1).optional(),
      pdf: z.string().min(1).optional(),
    })
    .nullish(),
});

const sourceApiJobCreation = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
  report_type: z.enum(reportTypes),
});

const sourceApiJobStatus = z.object({
  job_id: z.string().uuid(),
  status: z.string().min(1),
  report_type: z.string().optional(),
  report_period: z.string().optional(),
  markdown_file_url: z.string().min(1).nullish(),
  pdf_file_url: z.string().min(1).nullish(),
});

const pollIntervalMs = 3000;
const maxStatusReadAttempts = 3;
const maxPollDurationMs = 310_000;
const maxMarkdownBytes = 2 * 1024 * 1024;

export class ReportGenerationError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
  ) {
    super(code);
    this.name = 'ReportGenerationError';
  }
}

function isRetryableStatusReadError(error: unknown): boolean {
  if (error instanceof ReportGenerationError) return error.retryable;
  if (error instanceof TypeError) return true;
  return error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name);
}

export function isLeafReportGenerationConfigured(config: {
  serviceUrl?: string;
  serviceToken?: string;
}): config is { serviceUrl: string; serviceToken: string } {
  if (!config.serviceUrl || !config.serviceToken || config.serviceToken.trim().length < 32) {
    return false;
  }
  try {
    reportServiceOrigin(config.serviceUrl);
    return true;
  } catch {
    return false;
  }
}

export function isLeafReportSourceApiConfigured(config: {
  serviceUrl?: string;
  nodeEnv?: string;
  enabled?: boolean;
  localOnly?: boolean;
  publicOrigin?: string;
}): config is { serviceUrl: string; enabled: true } {
  if (!config.serviceUrl || config.enabled !== true) {
    return false;
  }
  if (config.nodeEnv === 'development' || config.nodeEnv === 'test') {
    // Explicitly enabled local/test runs may use the pinned company source API.
  } else if (config.nodeEnv === 'production' && config.localOnly === true) {
    try {
      const publicOrigin = new URL(config.publicOrigin ?? '');
      if (
        !['localhost', '127.0.0.1', '[::1]'].includes(publicOrigin.hostname) ||
        publicOrigin.username ||
        publicOrigin.password ||
        publicOrigin.pathname !== '/' ||
        publicOrigin.search ||
        publicOrigin.hash
      ) {
        return false;
      }
    } catch {
      return false;
    }
  } else {
    return false;
  }
  try {
    reportSourceServiceOrigin(config.serviceUrl);
    return true;
  } catch {
    return false;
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

function reportSourceServiceOrigin(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ReportGenerationError('REPORT_API_URL_INVALID');
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '54.218.143.104' ||
    url.port !== '8081' ||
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
    const retryable =
      response.status === 408 ||
      response.status === 425 ||
      response.status === 429 ||
      response.status >= 500;
    try {
      await response.body?.cancel();
    } catch {
      throw new ReportGenerationError('REPORT_API_RESPONSE_FAILED', retryable);
    }
    throw new ReportGenerationError('REPORT_API_RESPONSE_FAILED', retryable);
  }
  try {
    return await response.json();
  } catch {
    throw new ReportGenerationError('REPORT_API_RESPONSE_INVALID');
  }
}

function artifactUrl(
  origin: URL,
  path: string,
  jobId: string,
  groupId: string,
  format: 'markdown' | 'pdf',
): string {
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
    resolved.pathname !== `/report-artifacts/${jobId}/${format}` ||
    resolved.searchParams.get('id_group') !== groupId ||
    resolved.searchParams.getAll('id_group').length !== 1 ||
    !/^\d+$/.test(resolved.searchParams.get('expires') ?? '') ||
    resolved.searchParams.getAll('expires').length !== 1 ||
    !/^[a-f\d]{64}$/i.test(resolved.searchParams.get('signature') ?? '') ||
    resolved.searchParams.getAll('signature').length !== 1 ||
    [...resolved.searchParams.keys()].some(
      (key) => !['id_group', 'expires', 'signature'].includes(key),
    )
  ) {
    throw new ReportGenerationError('REPORT_ARTIFACT_URL_INVALID');
  }
  return resolved.toString();
}

function sourceApiArtifactUrl(
  origin: URL,
  value: string,
  jobId: string,
  format: 'md' | 'pdf',
): string {
  let resolved: URL;
  try {
    resolved = new URL(value, origin);
  } catch {
    throw new ReportGenerationError('REPORT_ARTIFACT_URL_INVALID');
  }
  if (
    resolved.origin !== origin.origin ||
    resolved.username ||
    resolved.password ||
    resolved.pathname !== `/report-generation/jobs/${jobId}/file` ||
    resolved.searchParams.get('format') !== format ||
    [...resolved.searchParams.keys()].some((key) => !['format', 'download'].includes(key)) ||
    resolved.searchParams.getAll('format').length !== 1 ||
    resolved.searchParams.getAll('download').length > 1 ||
    (resolved.searchParams.has('download') &&
      !['0', '1'].includes(resolved.searchParams.get('download') ?? ''))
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
  serviceToken: string | undefined,
  authorizeGroup: (groupId: string) => Promise<void>,
  fetchImpl: typeof fetch = fetch,
  options: { allowCompanySourceApi?: boolean } = {},
): DynamicStructuredTool {
  const sourceApi = options.allowCompanySourceApi === true;
  const origin = sourceApi
    ? reportSourceServiceOrigin(serviceUrl)
    : reportServiceOrigin(serviceUrl);
  if (!sourceApi && (!serviceToken || serviceToken.trim().length < 32))
    throw new ReportGenerationError('REPORT_API_TOKEN_NOT_CONFIGURED');
  const headers: Record<string, string> = {
    ...(sourceApi ? {} : { Authorization: `Bearer ${serviceToken}` }),
    Accept: 'application/json',
  };

  return new DynamicStructuredTool({
    name: 'leaf_generate_report',
    description: [
      'Generate a source report for an authorized Group using inclusive ISO dates (YYYY-MM-DD) and an explicit report type.',
      'Use ai_manager_daily_operations_report for daily reports and ai_manager_weekly_operations_report for weekly reports.',
      'Hillcrest monthly reports are limited to Group 764 and an exact calendar month; choose either hillcrest_monthly_management_summary or hillcrest_monthly_complete_operations_report.',
      ...(sourceApi
        ? [
            'The configured LEAF report API selects daily, weekly, or complete monthly report type from the date range.',
            'Monthly management-summary reports are unavailable on this source API.',
          ]
        : []),
      'Returns Markdown and the API-provided PDF and Markdown links.',
    ].join(' '),
    schema: sourceApi ? sourceApiReportInput : reportInput,
    func: async ({ groupId, dateFrom, dateTo, reportType }) => {
      try {
        await authorizeGroup(groupId);
      } catch {
        return JSON.stringify({ success: false, code: 'REPORT_ACCESS_DENIED' });
      }

      let created: z.infer<typeof jobCreation> | z.infer<typeof sourceApiJobCreation>;
      try {
        const response = await fetchImpl(
          new URL(sourceApi ? '/report-generation/jobs' : '/report-jobs', origin),
          {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(
              sourceApi
                ? { id_group: Number(groupId), date_from: dateFrom, date_to: dateTo }
                : {
                    id_group: groupId,
                    date_from: dateFrom,
                    date_to: dateTo,
                    report_type: reportType,
                    callback_enabled: false,
                    options: { disable_s3: true },
                  },
            ),
          },
        );
        const payload = await responseJson(response);
        created = sourceApi ? sourceApiJobCreation.parse(payload) : jobCreation.parse(payload);
        if (!sourceApi && (created as z.infer<typeof jobCreation>).id_group !== groupId) {
          throw new ReportGenerationError('REPORT_GROUP_ID_MISMATCH');
        }
        if (
          sourceApi &&
          (created as z.infer<typeof sourceApiJobCreation>).report_type !== reportType
        ) {
          throw new ReportGenerationError('REPORT_TYPE_MISMATCH');
        }
      } catch (error) {
        return JSON.stringify({
          success: false,
          code: error instanceof ReportGenerationError ? error.code : 'REPORT_JOB_OUTCOME_UNKNOWN',
        });
      }

      const deadline = Date.now() + maxPollDurationMs;
      let status: z.infer<typeof jobStatus> | z.infer<typeof sourceApiJobStatus> | undefined;
      let statusReadFailures = 0;
      while (Date.now() < deadline) {
        try {
          const response = await fetchImpl(
            new URL(
              sourceApi
                ? `/report-generation/jobs/${encodeURIComponent(created.job_id)}`
                : `/report-jobs/${encodeURIComponent(created.job_id)}` +
                  `?id_group=${encodeURIComponent(groupId)}`,
              origin,
            ),
            {
              method: 'GET',
              redirect: 'error',
              signal: AbortSignal.timeout(15_000),
              headers,
            },
          );
          const payload = await responseJson(response);
          const receivedStatus = sourceApi
            ? sourceApiJobStatus.parse(payload)
            : jobStatus.parse(payload);
          if (receivedStatus.job_id !== created.job_id) {
            throw new ReportGenerationError('REPORT_JOB_ID_MISMATCH');
          }
          if (!sourceApi && (receivedStatus as z.infer<typeof jobStatus>).id_group !== groupId) {
            throw new ReportGenerationError('REPORT_GROUP_ID_MISMATCH');
          }
          status = receivedStatus;
        } catch (error) {
          const code =
            error instanceof ReportGenerationError ? error.code : 'REPORT_JOB_STATUS_UNKNOWN';
          if (!isRetryableStatusReadError(error)) {
            return JSON.stringify({ success: false, jobId: created.job_id, code });
          }
          statusReadFailures += 1;
          if (statusReadFailures < maxStatusReadAttempts && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
            continue;
          }
          return JSON.stringify({ success: false, jobId: created.job_id, code });
        }
        statusReadFailures = 0;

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

      if (
        !status ||
        status.status !== 'succeeded' ||
        (!sourceApi && !('artifact_urls' in status && status.artifact_urls))
      ) {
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
        if (sourceApi) {
          const sourceStatus = status as z.infer<typeof sourceApiJobStatus>;
          if (!sourceStatus.markdown_file_url || !sourceStatus.pdf_file_url) {
            throw new ReportGenerationError('REPORT_ARTIFACTS_UNAVAILABLE');
          }
          markdownUrl = sourceApiArtifactUrl(
            origin,
            sourceStatus.markdown_file_url,
            created.job_id,
            'md',
          );
          pdfUrl = sourceApiArtifactUrl(origin, sourceStatus.pdf_file_url, created.job_id, 'pdf');
        } else {
          const sourceStatus = status as z.infer<typeof jobStatus>;
          const signedArtifacts = sourceStatus.artifact_urls;
          if (!signedArtifacts?.markdown || !signedArtifacts.pdf) {
            throw new ReportGenerationError('REPORT_ARTIFACTS_UNAVAILABLE');
          }
          markdownUrl = artifactUrl(
            origin,
            signedArtifacts.markdown,
            created.job_id,
            groupId,
            'markdown',
          );
          pdfUrl = artifactUrl(origin, signedArtifacts.pdf, created.job_id, groupId, 'pdf');
        }
      } catch (error) {
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          status: status.status,
          code: error instanceof ReportGenerationError ? error.code : 'REPORT_ARTIFACT_URL_INVALID',
        });
      }

      if (sourceApi && status.report_type && status.report_type !== reportType) {
        return JSON.stringify({
          success: false,
          jobId: created.job_id,
          code: 'REPORT_TYPE_MISMATCH',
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
          reportType: sourceApi
            ? (created as z.infer<typeof sourceApiJobCreation>).report_type
            : status.report_type,
          reportPeriod: sourceApi
            ? (status as z.infer<typeof sourceApiJobStatus>).report_period
            : undefined,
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

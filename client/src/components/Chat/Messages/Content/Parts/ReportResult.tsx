import MarkdownLite from '../MarkdownLite';
import { useLocalize } from '~/hooks';

export interface LeafReportResult {
  markdown: string;
  markdownUrl: string;
  pdfUrl: string;
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseLeafReportResult(output: string | null | undefined): LeafReportResult | null {
  if (!output) {
    return null;
  }
  try {
    const result: unknown = JSON.parse(output);
    if (typeof result !== 'object' || result === null || !('success' in result)) {
      return null;
    }
    const report = result as Record<string, unknown>;
    if (
      report.success !== true ||
      typeof report.markdown !== 'string' ||
      report.markdown.trim().length === 0 ||
      !isHttpUrl(report.markdownUrl) ||
      !isHttpUrl(report.pdfUrl)
    ) {
      return null;
    }
    return {
      markdown: report.markdown,
      markdownUrl: report.markdownUrl,
      pdfUrl: report.pdfUrl,
    };
  } catch {
    return null;
  }
}

export default function ReportResult({ report }: { report: LeafReportResult }) {
  const localize = useLocalize();
  return (
    <section
      aria-label={localize('com_ui_report_generated')}
      className="border-border-light bg-surface-secondary my-2 w-full min-w-0 rounded-lg border px-4 py-3"
    >
      <nav
        aria-label={localize('com_ui_report_downloads')}
        className="mb-3 flex flex-wrap gap-3 text-sm"
      >
        <a href={report.markdownUrl} target="_blank" rel="noopener noreferrer">
          {localize('com_ui_report_markdown_download')}
        </a>
        <a href={report.pdfUrl} target="_blank" rel="noopener noreferrer">
          {localize('com_ui_report_pdf_download')}
        </a>
      </nav>
      <div className="min-w-0 break-words">
        <MarkdownLite content={report.markdown} codeExecution={false} />
      </div>
    </section>
  );
}

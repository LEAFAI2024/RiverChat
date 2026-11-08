import { render, screen } from '@testing-library/react';
import ReportResult, { parseLeafReportResult } from '../ReportResult';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('../../MarkdownLite', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="report-markdown">{content}</div>,
}));

const sourceReport = {
  success: true,
  markdown: '# Synthetic daily report\n\n- Work orders: 3',
  markdownUrl: 'https://reports.example.test/signed/report.md',
  pdfUrl: 'https://reports.example.test/signed/report.pdf',
};

describe('parseLeafReportResult', () => {
  it('accepts a successful source report with both HTTP download links', () => {
    expect(parseLeafReportResult(JSON.stringify(sourceReport))).toEqual({
      markdown: sourceReport.markdown,
      markdownUrl: sourceReport.markdownUrl,
      pdfUrl: sourceReport.pdfUrl,
    });
  });

  it.each([
    '',
    '{invalid json',
    JSON.stringify({ ...sourceReport, success: false }),
    JSON.stringify({ ...sourceReport, markdown: '' }),
    JSON.stringify({ ...sourceReport, markdownUrl: 'javascript:alert(1)' }),
    JSON.stringify({ ...sourceReport, pdfUrl: null }),
  ])('rejects non-renderable report output %s', (output) => {
    expect(parseLeafReportResult(output)).toBeNull();
  });
});

test('renders the full Markdown body and both source-provided download links', () => {
  render(<ReportResult report={parseLeafReportResult(JSON.stringify(sourceReport))!} />);

  expect(screen.getByRole('region', { name: 'com_ui_report_generated' })).toBeInTheDocument();
  expect(screen.getByTestId('report-markdown')).toHaveTextContent(
    /Synthetic daily report\s+- Work orders: 3/,
  );
  expect(screen.getByRole('link', { name: 'com_ui_report_markdown_download' })).toHaveAttribute(
    'href',
    sourceReport.markdownUrl,
  );
  expect(screen.getByRole('link', { name: 'com_ui_report_pdf_download' })).toHaveAttribute(
    'href',
    sourceReport.pdfUrl,
  );
});

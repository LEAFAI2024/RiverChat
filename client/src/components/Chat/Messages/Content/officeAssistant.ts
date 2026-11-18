import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

export type OfficeSelectionTarget =
  | { kind: 'word' | 'presentation'; selectedText: string; captureRevision: number }
  | {
      kind: 'spreadsheet';
      sheet: string;
      range: string;
      cellCount: number;
      captureRevision: number;
      contextComplete?: boolean;
      value?: string;
      formula?: string;
      values?: string[][];
      formulas?: string[][];
    };

export interface OfficeApplyCommand {
  requestId: string;
  target: OfficeSelectionTarget;
  text: string;
  cellValues?: string[][];
}

export const MAX_OFFICE_CONTEXT_CHARS = 100_000;
export type ReadOfficeSelection = () => Promise<{
  context: string;
  target: OfficeSelectionTarget | null;
} | null>;
export const MAX_OFFICE_APPLY_CHARS = 100_000;
const MAX_SPREADSHEET_CELLS = 1000;

export function getSavedMessageText(message: TMessage): string {
  if (typeof message.text === 'string' && message.text.length > 0) return message.text;
  return (message.content ?? [])
    .flatMap((part) => {
      if (part == null || part.type !== ContentTypes.TEXT) return [];
      if (typeof part.text === 'string') return [part.text];
      return typeof part.text?.value === 'string' ? [part.text.value] : [];
    })
    .join('');
}

export function buildOfficeRequestPrompt(
  prompt: string,
  target: OfficeSelectionTarget | null,
): string {
  if (target?.kind !== 'spreadsheet' || target.cellCount <= 1 || !target.values?.length) {
    return prompt;
  }
  const columns = target.values[0]?.length ?? 0;
  if (columns === 0) return prompt;
  return [
    prompt,
    `For the selected spreadsheet range ${target.sheet}!${target.range} (${target.values.length} rows by ${columns} columns), return only the complete edited range as plain tab-separated text. Return exactly ${target.values.length} lines with ${columns} tab-separated fields on every line. Do not add numbering, Markdown, code fences, headings, or explanations. Preserve cells that should not change, and represent empty cells as empty tab-separated fields.`,
  ].join('\n\n');
}

export function parseSpreadsheetResponse(
  target: OfficeSelectionTarget,
  text: string,
): string[][] | null {
  if (
    target.kind !== 'spreadsheet' ||
    target.cellCount <= 1 ||
    target.cellCount > MAX_SPREADSHEET_CELLS
  ) {
    return null;
  }
  const source = target.values;
  if (!source || source.length === 0 || source.some((row) => row.length === 0)) return null;
  const columns = source[0].length;
  if (
    source.some((row) => row.length !== columns) ||
    source.length * columns !== target.cellCount
  ) {
    return null;
  }
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const result = rows.map((row) => row.split('\t'));
  if (result.length !== source.length || result.some((row) => row.length !== columns)) return null;
  return result;
}

function hasSpreadsheetSnapshot(target: Extract<OfficeSelectionTarget, { kind: 'spreadsheet' }>) {
  if (target.contextComplete === false) return false;
  if (target.cellCount === 1) {
    return typeof target.value === 'string' && typeof target.formula === 'string';
  }
  return (
    target.cellCount <= MAX_SPREADSHEET_CELLS &&
    target.values !== undefined &&
    target.formulas !== undefined &&
    target.values.length > 0 &&
    target.values.length === target.formulas.length &&
    target.values.every(
      (row, index) => row.length > 0 && row.length === target.formulas?.[index]?.length,
    ) &&
    target.values.flat().length === target.cellCount
  );
}

export function canApplyOfficeResponse(target: OfficeSelectionTarget | null): boolean {
  if (!target) return false;
  if (!Number.isSafeInteger(target.captureRevision) || target.captureRevision < 1) return false;
  if (target.kind === 'spreadsheet') return hasSpreadsheetSnapshot(target);
  return target.selectedText.length > 0;
}

export function canApplyOfficeText(target: OfficeSelectionTarget | null, text: string): boolean {
  if (
    !canApplyOfficeResponse(target) ||
    text.length === 0 ||
    text.length > MAX_OFFICE_APPLY_CHARS
  ) {
    return false;
  }
  if (target?.kind !== 'spreadsheet' || target.cellCount === 1) return true;
  return parseSpreadsheetResponse(target, text) !== null;
}

const officeApplyErrorCodes = new Set([
  'INVALID_TEXT',
  'SELECTION_CHANGED',
  'SELECTION_REVISION_CHANGED',
  'SELECTION_REQUIRED',
  'HISTORY_CHECKPOINT_FAILED',
  'EDITOR_WRITE_FAILED',
  'MISSING_TARGET',
  'UNSUPPORTED_EDITOR',
  'UNSUPPORTED_RANGE',
  'UNSUPPORTED_TARGET',
]);

/** Only known protocol codes may reach browser diagnostics. */
export function officeApplyErrorCode(code: unknown): string {
  return typeof code === 'string' && officeApplyErrorCodes.has(code)
    ? code
    : 'UNKNOWN_APPLY_FAILURE';
}

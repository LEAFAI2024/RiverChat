import { z } from 'zod';
import { Link } from 'react-router-dom';
import useLocalize from '~/hooks/useLocalize';

const savedResult = z.object({
  success: z.literal(true),
  note: z.object({ id: z.string().min(1), title: z.string().min(1) }),
  url: z.string(),
});

/** Navigation comes from the actual tool result, not an LLM-rewritten URL. */
export default function NotebookSavedLink({ output }: { output: string }) {
  const localize = useLocalize();
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return <p role="alert">{localize('com_ui_notebook_result_invalid')}</p>;
  }
  const result = savedResult.safeParse(value);
  if (
    !result.success ||
    result.data.url !== `/notebook?note=${encodeURIComponent(result.data.note.id)}`
  ) {
    return <p role="alert">{localize('com_ui_notebook_result_invalid')}</p>;
  }
  return (
    <Link
      className="text-text-primary inline-block max-w-full break-words py-2 underline"
      to={result.data.url}
    >
      {localize('com_ui_notebook_open_saved')}: {result.data.note.title}
    </Link>
  );
}

import { filexMarkdownLink, filexOpenUrl } from 'librechat-data-provider';
import type { FileSelection } from './Preview';

export function createFilexShareMessage(files: FileSelection[], projectName: string): string {
  if (files.length === 0) throw new Error('FILEX_SHARE_REQUIRES_FILE');

  const references = files
    .map((file) => {
      const openUrl = filexOpenUrl(
        file.projectId,
        file.resourceId,
        file.path,
        file.name,
      );
      return `- ${filexMarkdownLink(file.name, openUrl)} (path: ${file.path})`;
    })
    .join('\n');

  return [
    `The user shared ${files.length === 1 ? 'a file' : 'files'} from FileX.`,
    `Project: ${projectName} (project ID ${files[0]?.projectId}).`,
    'These are references to the originals; do not expect uploaded copies.',
    references,
    'Use the authorized FileX tools for this project to read the named file(s), then help with the user’s request.',
  ].join('\n');
}

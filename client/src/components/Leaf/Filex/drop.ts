export type DroppedFile = { file: File; relativePath: string };

type FileSystemEntryLike = {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?: (resolve: (file: File) => void, reject: (error: DOMException) => void) => void;
  createReader?: () => {
    readEntries: (
      resolve: (entries: FileSystemEntryLike[]) => void,
      reject: (error: DOMException) => void,
    ) => void;
  };
};
type TransferItemWithEntry = DataTransferItem & {
  webkitGetAsEntry?: () => FileSystemEntryLike | null;
};

async function readEntry(entry: FileSystemEntryLike, prefix = ''): Promise<DroppedFile[]> {
  if (entry.isFile) {
    if (!entry.file) throw new Error('FILEX_DROP_READ_FAILED');
    const file = await new Promise<File>((resolve, reject) => {
      entry.file?.(resolve, reject);
    });
    return [{ file, relativePath: prefix ? `${prefix}/${entry.name}` : entry.name }];
  }
  if (!entry.isDirectory || !entry.createReader) throw new Error('FILEX_DROP_READ_FAILED');

  const reader = entry.createReader();
  const children: FileSystemEntryLike[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const directoryPath = prefix ? `${prefix}/${entry.name}` : entry.name;
  const files: DroppedFile[] = [];
  for (const child of children) files.push(...(await readEntry(child, directoryPath)));
  return files;
}

export async function collectDroppedFiles(transfer: DataTransfer): Promise<DroppedFile[]> {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file');
  const files: DroppedFile[] = [];
  for (const item of items) {
    const entry = (item as TransferItemWithEntry).webkitGetAsEntry?.();
    if (entry) {
      files.push(...(await readEntry(entry)));
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push({ file, relativePath: file.name });
  }
  if (files.length === 0 && items.length === 0) {
    files.push(...Array.from(transfer.files, (file) => ({ file, relativePath: file.name })));
  }
  if (files.length === 0) throw new Error('FILEX_DROP_EMPTY');
  return files;
}

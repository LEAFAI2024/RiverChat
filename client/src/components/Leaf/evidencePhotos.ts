const MAX_EVIDENCE_PHOTO_BYTES = 15 * 1024 * 1024;

const ALLOWED_EVIDENCE_MIME_TYPES = new Set(['image/jpeg', 'image/png']);
const ALLOWED_EVIDENCE_EXTENSIONS = /\.(jpe?g|png)$/i;

export function validateEvidencePhotos(files: File[]): {
  accepted: File[];
  rejected: boolean;
} {
  const accepted: File[] = [];
  let rejected = false;

  for (const file of files) {
    const hasSupportedType = file.type
      ? ALLOWED_EVIDENCE_MIME_TYPES.has(file.type)
      : ALLOWED_EVIDENCE_EXTENSIONS.test(file.name);
    if (!hasSupportedType || file.size > MAX_EVIDENCE_PHOTO_BYTES) {
      rejected = true;
      continue;
    }
    accepted.push(file);
  }

  return { accepted, rejected };
}

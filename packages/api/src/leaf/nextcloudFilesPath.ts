export function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isSafeNextcloudPath(value: string, absolute = false): boolean {
  if (
    value.length > 1024 ||
    (absolute ? !value.startsWith('/') : value.startsWith('/')) ||
    value.startsWith('//') ||
    value.includes('//') ||
    value.includes('\\') ||
    hasControlCharacters(value)
  )
    return false;
  try {
    return value.split('/').every((segment) => {
      let decoded = segment;
      for (let depth = 0; depth < 5; depth++) {
        if (decoded === '.' || decoded === '..' || /[\\/]/.test(decoded)) return false;
        if (hasControlCharacters(decoded)) return false;
        if (!/%[\da-f]{2}/i.test(decoded)) return true;
        const next = decoded.replace(/(?:%[\da-f]{2})+/gi, (encoded) =>
          decodeURIComponent(encoded),
        );
        if (next === decoded) return true;
        decoded = next;
      }
      return false;
    });
  } catch {
    return false;
  }
}

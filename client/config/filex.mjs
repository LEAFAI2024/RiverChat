import { createHash } from 'node:crypto';

// FileX 0.59 hands Open to its host but leaves Preview/Space on unauthenticated
// media URLs. Extend that same handoff after its encrypted-file guards. Keep the
// published package intact; reject a changed SDK rather than patching guessed code.
const digest = 'f402dc3698c40956ed9cbc4b9e4821a98ab037b4f2b0a46514a0a77d6e926c1d';
const edits = [
  [
    '\n      vr.value = "view", li.value = null, ka.value = o, Cn.value = !0, mr(o);',
    '\n      if (N.config.openInHost) { kr(o); return; }',
  ],
  [
    '\n        gi.value = l, Qi.value = !0, mr(l);',
    '\n        if (N.config.openInHost) { kr(l); return; }',
  ],
];

/** @param {string} source */
export function hostPreviews(source) {
  const code = source.replace(/\r\n/g, '\n');
  if (createHash('sha256').update(code).digest('hex') !== digest) {
    throw new Error('FileX preview adapter requires the verified 0.59.0 bundle');
  }
  return edits.reduce((result, [anchor, guard]) => {
    if (result.split(anchor).length !== 2) {
      throw new Error('FileX preview adapter anchor is not unique');
    }
    return result.replace(anchor, guard + anchor);
  }, code);
}

/**
 * Vite applies this to the pinned native custom element in serve and build.
 * @returns {import('vite').Plugin}
 */
export default function filexPreviews() {
  return {
    name: 'filex-host-previews',
    enforce: 'pre',
    transform(code, id) {
      const path = id.replaceAll('\\', '/').split('?', 1)[0];
      if (!/\/node_modules\/@brftech\/filex\/dist\/index-[^/]+\.js$/.test(path)) {
        return null;
      }
      return { code: hostPreviews(code), map: null };
    },
  };
}

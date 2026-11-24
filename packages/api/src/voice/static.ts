import express from 'express';
import type { RequestHandler } from 'express';

/** Serve only files present in the packaged Voice handoff bundle. */
export function createVoiceHandoffStaticMiddleware(root: string): RequestHandler {
  const serveFile = express.static(root, {
    dotfiles: 'deny',
    fallthrough: true,
    index: false,
    redirect: false,
  });
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.sendStatus(404);
      return;
    }
    serveFile(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      res.sendStatus(404);
    });
  };
}

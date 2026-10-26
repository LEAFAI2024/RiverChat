import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

// Test-only, generated transport. No credentials, database or live API connection.
const directory = path.resolve(process.argv[2]);
const seed = 20261026;
const count = 10_000;
const requests = { pages: 0, rows: 0 };
let userAgent = '';
function message(room, index) {
  let state = (seed + index) >>> 0;
  let payload = '';
  for (let i = 0; i < 4096; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    payload += String.fromCharCode(33 + (state % 90));
  }
  return {
    messageId: `${room}-${index}`,
    conversationId: room,
    parentMessageId: index ? `${room}-${index - 1}` : null,
    text: `Synthetic ${room} message ${index}\n${payload}`,
    isCreatedByUser: index % 2 === 0,
    createdAt: new Date(1700000000000 + index * 1000).toISOString(),
    updatedAt: new Date(1700000000000 + index * 1000).toISOString(),
  };
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:33126');
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === '/fixture/messages') {
      userAgent = req.headers['user-agent'] ?? '';
      if (url.searchParams.get('failure') === '1') {
        res.writeHead(503).end();
        return;
      }
      if (url.searchParams.get('delay') === '1')
        await new Promise((resolve) => setTimeout(resolve, 5000));
      const room = url.searchParams.get('conversationId');
      const size = Number(url.searchParams.get('pageSize'));
      if (!['fixture-a', 'fixture-b', 'fixture-c'].includes(room) || ![20, 40].includes(size)) {
        res.writeHead(400).end();
        return;
      }
      const cursor = url.searchParams.get('cursor');
      const asc = url.searchParams.get('sortDirection') === 'asc';
      const boundary = cursor ? Number(cursor.slice(2)) : count;
      if (!Number.isInteger(boundary) || boundary < 0 || boundary > count) {
        res.writeHead(400).end();
        return;
      }
      const start = asc ? boundary : Math.max(0, boundary - size);
      const end = asc ? Math.min(count, boundary + size) : boundary;
      const rows = Array.from({ length: end - start }, (_, n) => message(room, start + n));
      if (!asc) rows.reverse();
      requests.pages++;
      requests.rows += rows.length;
      let nextCursor = null;
      if (asc && end < count) nextCursor = `a:${end}`;
      if (!asc && start > 0) nextCursor = `b:${start}`;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          messages: rows,
          nextCursor,
          oppositeCursor: asc ? `b:${start}` : `a:${end}`,
        }),
      );
      return;
    }
    if (url.pathname === '/fixture/status') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ seed, count, ...requests, userAgent }));
      return;
    }
    if (url.pathname === '/fixture/image.svg') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="lightgray"/><text x="20" y="30">Synthetic delayed image</text></svg>',
        );
      }, 800);
      return;
    }
    const relative =
      url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(directory, relative);
    if (!file.startsWith(`${directory}${path.sep}`)) {
      res.writeHead(403).end();
      return;
    }
    const bytes = await readFile(file);
    const contentTypes = { '.js': 'text/javascript', '.css': 'text/css' };
    res.writeHead(200, {
      'Content-Type': contentTypes[path.extname(file)] ?? 'text/html',
      'Cache-Control': 'no-store',
    });
    res.end(bytes);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      res.writeHead(404).end();
      return;
    }
    process.stderr.write('Fixture request failed unexpectedly\n');
    res.writeHead(500).end();
  }
});
server.listen(33126, '127.0.0.1', () =>
  process.stdout.write('chat-cache fixture http://127.0.0.1:33126 seed=20261026 rows=10000\n'),
);
process.on('SIGINT', () => server.close());
process.on('SIGTERM', () => server.close());

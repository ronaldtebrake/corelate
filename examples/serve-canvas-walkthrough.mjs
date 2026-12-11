import { once } from 'node:events';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { replayDrupalEditor } from './replay-drupal-editor.mjs';

const host = '127.0.0.1';
const root = realpathSync(fileURLToPath(new URL('../site/', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.patch': 'text/plain; charset=utf-8', '.cypher': 'text/plain; charset=utf-8',
  '.rl': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.gz': 'application/gzip',
};

function videoRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

function asset(request, response) {
  const pathname = request.url.split('?')[0];
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = types[extname(name)];
  if (!type || !/^(?:(?:evidence(?:\/pr-2)?|media)\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) {
    return response.writeHead(404).end();
  }
  const file = join(root, name);
  let stat;
  try {
    stat = statSync(file);
    if (!stat.isFile() || realpathSync(file) !== file) return response.writeHead(404).end();
  } catch {
    return response.writeHead(404).end();
  }

  const size = stat.size;
  let range;
  if (type === 'video/mp4') {
    response.setHeader('Accept-Ranges', 'bytes');
    if (request.headers.range !== undefined) {
      range = videoRange(request.headers.range, size);
      if (!range) return response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    }
  }
  response.writeHead(range ? 206 : 200, {
    'Content-Type': type,
    'Content-Length': range ? range.end - range.start + 1 : size,
  });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file, range);
  response.on('close', () => stream.destroy());
  stream.on('error', () => response.destroy()).pipe(response);
}

export async function startWalkthrough({ port = 4185 } = {}) {
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const bound = request.socket.localPort;
    if (![`${host}:${bound}`, `localhost:${bound}`].includes(request.headers.host)) {
      return response.writeHead(403).end();
    }
    const status = request.url === '/api/relate/status';
    if (status || request.url === '/api/drupal/plan') {
      if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end();
      // Only the packaged replay can run. No user-supplied Cypher or file paths.
      response.setHeader('Content-Type', 'application/json');
      try {
        const result = status ? { mode: 'live', status: 'ready', drupal: true } : replayDrupalEditor();
        return response.end(JSON.stringify(result));
      } catch {
        return response.writeHead(500).end(JSON.stringify({ error: 'Could not verify the replay.' }));
      }
    }
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return asset(request, response);
  });
  server.listen(port, host);
  await once(server, 'listening');
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = process.argv[2] ?? '4185';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Expected a local port number.');
  const server = await startWalkthrough({ port: Number(port) });
  console.log(`CoRelate walkthrough at http://${host}:${server.address().port}/`);
}

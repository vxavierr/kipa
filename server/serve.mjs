// Servidor local do Kipa. Sobe atrás do portless como https://kipa.localhost.
// Serve só o canvas (canvas/ e src/lib/) e, para agentes e para navegador sem a extensão,
// o arquivo de dados /kipa.json. Escuta apenas em 127.0.0.1.
// Uso: node server/serve.mjs [--port 4977] [--seed arquivo.jsonl]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const port = Number(arg('port', process.env.PORT || 4977));
const seed = arg('seed', '');
// --px: só para teste em navegador sem rede. Repassa imagens de pbs.twimg.com por /px/, com cache em disco.
const pxDir = process.argv.includes('--px') ? path.join(os.tmpdir(), 'xsc-px') : '';
if (pxDir) fs.mkdirSync(pxDir, { recursive: true });
const data = path.join(process.env.XSC_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'kipa'), 'kipa.json');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jsonl': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function send(res, code, type, body) {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(body);
}
function file(res, p, type) {
  fs.readFile(p, (err, buf) => (err ? send(res, 404, 'text/plain; charset=utf-8', 'não encontrado') : send(res, 200, type || types[path.extname(p)] || 'application/octet-stream', buf)));
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', '');
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);
  if (p === '/ping') return send(res, 200, 'text/plain', 'kipa');
  if (p === '/kipa.json') return file(res, data, types['.json']);
  if (p === '/dev-seed.jsonl') return seed ? file(res, seed) : send(res, 404, 'text/plain', '');
  if (pxDir && p.startsWith('/px/')) {
    const key = path.join(pxDir, crypto.createHash('sha1').update(p + url.search).digest('hex'));
    return fs.readFile(key, async (err, buf) => {
      try {
        if (err) {
          const r = await fetch('https://pbs.twimg.com/' + p.slice(4) + url.search, { signal: AbortSignal.timeout(15000) });
          if (!r.ok) return send(res, r.status, 'text/plain', '');
          buf = Buffer.from(await r.arrayBuffer());
          fs.writeFile(key, buf, () => {});
        }
        send(res, 200, 'image/jpeg', buf);
      } catch (e) { send(res, 502, 'text/plain', ''); }
    });
  }
  if (p === '/' || p === '/index.html') {
    // A página mora em canvas/; o <base> faz os caminhos relativos dela valerem na raiz.
    return fs.readFile(path.join(root, 'canvas', 'index.html'), 'utf8', (err, html) =>
      err ? send(res, 500, 'text/plain', 'canvas ausente') : send(res, 200, types['.html'], html.replace('<head>', '<head>\n<base href="/canvas/">')));
  }
  const abs = path.join(root, path.normalize(p));
  const ok = [path.join(root, 'canvas') + path.sep, path.join(root, 'src', 'lib') + path.sep, path.join(root, 'icons') + path.sep].some((d) => abs.startsWith(d));
  if (!ok || !types[path.extname(abs)]) return send(res, 404, 'text/plain; charset=utf-8', 'não encontrado');
  file(res, abs);
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? 'já existe um servidor nessa porta; saindo' : e.message); process.exit(e.code === 'EADDRINUSE' ? 0 : 1); });
server.listen(port, '127.0.0.1', () => console.log('kipa em http://127.0.0.1:' + port));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));

// Uso: node qa.mjs <saida> <roteiro.json>. Motor de render local descartável, só 127.0.0.1, sem login.
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const out = process.argv[2]; const jobs = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'xsc-prof-'));
const ch = spawn('nice', ['-n', '19', 'chromium', '--headless=new', '--user-data-dir=' + prof, '--remote-debugging-port=0', '--no-first-run', '--hide-scrollbars',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port; for (let i = 0; i < 40 && !port; i++) { await sleep(250); try { port = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const wait = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result.exceptionDetails ? 'EXC ' + JSON.stringify(r.result.exceptionDetails.exception.description).slice(0, 300) : r.result.result.value; };
await send('Page.enable'); await send('Runtime.enable');
try {
  for (const j of jobs) {
    const vp = j.vp || { width: 1440, height: 900 };
    await send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: j.dpr || 1, mobile: !!vp.mobile });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: j.light ? 'light' : 'dark' }] });
    await send('Page.navigate', { url: 'http://127.0.0.1:4979/?qa=1&px=1' + (j.q || '') });
    await sleep(j.wait || 4000);
    for (const st of j.steps || [{}]) {
      if (st.js) { const r = await ev(st.js); if (r !== undefined && r !== null) console.log(j.name, st.name || '', '->', JSON.stringify(r)); }
      if (st.key) for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: st.key, code: st.code || st.key, windowsVirtualKeyCode: st.vk || 0 });
      await sleep(st.wait || 1500);
      if (st.shot !== false) {
        const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
        const f = path.join(out, j.name + (st.name ? '-' + st.name : '') + '.jpg');
        fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); console.log('shot', f);
      }
    }
  }
} finally { ws.close(); ch.kill(); await sleep(400); fs.rmSync(prof, { recursive: true, force: true }); }

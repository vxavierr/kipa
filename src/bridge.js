// Mundo isolado: leva o que o inject.js captou até o service worker e, quando esta aba foi
// aberta pela sincronização, conduz a leitura: pede página por página e para cedo quando chega
// no que o acervo já tem.
(() => {
  const TAG = 'xsc-capture';
  const CMD = 'xsc-cmd';
  const S = globalThis.XSCSync;
  const ops = {};
  let captured = 0;
  let batches = 0;
  let lastAdded = -1; // eslint-disable-line no-unused-vars
  let rid = 0;
  let job = null;             // leitura conduzida por esta aba
  const waiting = new Map();  // rid -> resolve
  let firstBatch = null;      // primeira página, pedida pela própria página do X

  let jobReady = false;
  const early = [];
  function onBatch(d) {
    captured += d.tweets.length;
    batches++;
    if (job && job.mode === 'smart') {
      // Aba da leitura conduzida: quem grava é o laço, para saber o que já era conhecido.
      // Pedidos repetidos da própria página são descartados, senão a página 1 chegaria toda "conhecida".
      if (!firstBatch && (d.folder || '') === (job.folder || '')) firstBatch = d;
      return;
    }
    send({ type: 'xsc:bookmarks', tweets: d.tweets, folder: d.folder || '' }).then((r) => { if (r && typeof r.added === 'number') lastAdded = r.added; });
  }

  const send = (msg) => { try { return chrome.runtime.sendMessage(msg).catch(() => {}); } catch (e) { return Promise.resolve(); } };
  // Aba escondida há mais de 5 minutos: o Chrome só deixa o temporizador da página disparar uma vez
  // por minuto. A espera fica então com o service worker, que não sofre esse freio.
  const sleep = (ms) => {
    const t0 = Date.now();
    return send({ type: 'xsc:wait', ms }).then(() => (Date.now() - t0 < ms * 0.8 ? new Promise((r) => setTimeout(r, ms)) : undefined));
  };
  const cmd = (payload, ms) => new Promise((resolve) => {
    const id = ++rid;
    waiting.set(id, resolve);
    setTimeout(() => { if (waiting.delete(id)) resolve(null); }, ms || 20000);
    window.postMessage(Object.assign({ source: CMD, rid: id }, payload), location.origin);
  });

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.source !== TAG) return;
    if (d.kind === 'bookmarks' && Array.isArray(d.tweets)) {
      if (d.rid && waiting.has(d.rid)) { const r = waiting.get(d.rid); waiting.delete(d.rid); r(d); return; }
      if (d.rid || !d.ok) return;
      if (!jobReady) { early.push(d); return; } // ainda não sei se esta aba conduz uma leitura
      onBatch(d);
    } else if ((d.kind === 'unsaveDone' || d.kind === 'ready') && waiting.has(d.rid)) {
      const r = waiting.get(d.rid); waiting.delete(d.rid); r(d);
    } else if (d.kind === 'folders' && Array.isArray(d.items)) {
      send({ type: 'xsc:folders', items: d.items });
    } else if (d.kind === 'seen' && typeof d.op === 'string') {
      const k = d.op.slice(0, 60);
      if (k in ops || Object.keys(ops).length < 40) ops[k] = (ops[k] || 0) + (d.n | 0);
    } else if (d.kind === 'sample' && typeof d.text === 'string') {
      send({ type: 'xsc:sample', op: d.op, reason: d.reason, text: d.text });
    } else if (d.kind === 'created' && typeof d.id === 'string') {
      send({ type: 'xsc:created', id: d.id, tweet: d.tweet || null });
    } else if (d.kind === 'deleted' && typeof d.id === 'string') {
      send({ type: 'xsc:deleted', id: d.id });
    }
  });

  // Em algumas contas /i/bookmarks cai em /i/history, com os salvos numa aba interna.
  async function waitFirstBatch(stopped, have) {
    for (let i = 0; i < 30 && !have() && !stopped(); i++) {
      await sleep(500);
      if (!(job && job.folder) && (i === 5 || i === 14)) { // dentro de pasta não clica: sairia dela
        const tab = [...document.querySelectorAll('[role="tab"]')].find((n) => /^\s*(itens salvos|salvos|bookmarks)\s*$/i.test(n.textContent || ''));
        if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
      }
    }
    return have();
  }

  // Leitura conduzida: funciona com a aba escondida, porque não depende de rolar a página.
  async function runSmart() {
    const ok = await waitFirstBatch(() => false, () => !!firstBatch);
    const folder = job.folder || '';
    const r = ok ? await S.runRead(job, firstBatch, {
      save: async (tweets) => { const x = await send({ type: 'xsc:bookmarks', tweets, folder }); return x && x.known; },
      next: (cursor) => cmd({ cmd: 'page', folder, cursor }),
      pause: () => sleep(350 + Math.random() * 400), // sem pressa: é a conta da pessoa
    }) : { count: 0, complete: false, pagerFailed: false, reason: 'a lista não carregou', seen: [] };
    send(Object.assign({ type: 'xsc:syncDone', ok, ops, folder, path: 'direta' }, r));
  }

  // Tirar dos salvos, a pedido do canvas.
  async function runAct() {
    let ready = null;
    for (let i = 0; i < 30; i++) {
      ready = await cmd({ cmd: 'ready' }, 2000);
      if (ready && ready.auth) break;
      await sleep(500);
    }
    const results = [];
    for (const id of (job.unsave || []).slice(0, 50)) {
      const r = ready && ready.auth ? await cmd({ cmd: 'unsave', id }, 20000) : null;
      results.push({ id, ok: !!(r && r.ok), reason: r ? r.reason || '' : 'sem sessão no X' });
      await sleep(400);
    }
    send({ type: 'xsc:actDone', results });
  }

  // Reserva: aba visível que rola a lista inteira. Só entra se a leitura conduzida for recusada pelo X.
  async function runScroll() {
    let stop = false;
    const pill = document.createElement('div');
    pill.style.cssText = 'position:fixed;z-index:2147483647;left:50%;bottom:28px;transform:translateX(-50%);display:flex;gap:14px;align-items:center;padding:10px 12px 10px 16px;border-radius:12px;background:#151517;color:#ededee;font:500 13px/1 system-ui,sans-serif;border:1px solid rgba(255,255,255,.12);box-shadow:0 8px 24px rgba(0,0,0,.35)';
    const label = document.createElement('span');
    const btn = document.createElement('button');
    btn.textContent = 'Parar';
    btn.style.cssText = 'all:unset;cursor:pointer;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,.1);font:500 12px/1 system-ui,sans-serif';
    btn.addEventListener('click', () => { stop = true; });
    pill.append(label, btn);
    const paint = () => { label.textContent = 'Kipa: ' + captured + ' posts lidos'; };
    paint();
    (document.body || document.documentElement).appendChild(pill);
    const ok = await waitFirstBatch(() => stop, () => batches > 0);
    let idle = 0;
    for (let round = 0; ok && round < 600 && !stop && idle < 7; round++) {
      const before = batches;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1200);
      idle = batches === before ? idle + 1 : 0;
      paint();
    }
    pill.remove();
    send({ type: 'xsc:syncDone', count: captured, ok, ops, stopped: stop, complete: false, folder: '', path: 'rolagem', seen: [] });
  }

  const start = () => send({ type: 'xsc:amISync' }).then((r) => {
    job = (r && r.job) || null;
    jobReady = true;
    for (const d of early.splice(0)) onBatch(d);
    if (!job) return;
    if (job.mode === 'smart') runSmart();
    else if (job.mode === 'scroll') runScroll();
    else if (job.mode === 'act') runAct();
  });
  // Pergunta logo: a primeira página da lista pode chegar antes do DOM ficar pronto.
  start();
})();

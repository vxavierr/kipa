// MAIN world: observa as respostas GraphQL que a própria página do X já pede e, quando a
// sincronização manda, pede as páginas seguintes da lista de salvos do mesmo jeito que a página
// pediria (mesmo endereço, mesmos cabeçalhos, sessão da própria página). Nada sai de x.com.
// A única escrita é tirar um post dos salvos, e só quando a pessoa pede isso no canvas.
(() => {
  const P = globalThis.__xscParse;
  try { delete globalThis.__xscParse; } catch (e) {}
  if (!P) return;

  const TAG = 'xsc-capture';
  const CMD = 'xsc-cmd';
  const cache = new Map();
  const sampled = new Set();
  const templates = new Map(); // '' = lista geral; id da pasta = lista da pasta
  const opIds = new Map();     // nome da operação -> id visto na página
  let auth = null;             // cabeçalhos da última chamada GraphQL da página
  const post = (payload) => window.postMessage(Object.assign({ source: TAG }, payload), location.origin);
  const origFetch = window.fetch;
  const KEEP = ['authorization', 'x-csrf-token', 'x-twitter-active-user', 'x-twitter-auth-type', 'x-twitter-client-language', 'x-client-transaction-id'];

  function opOf(url) {
    const m = /\/i\/api\/graphql\/([^/]+)\/([A-Za-z0-9_]+)/.exec(String(url || ''));
    if (!m) return '';
    opIds.set(m[2], m[1]);
    return m[2];
  }

  function tweetIdFrom(body) {
    try { return String(JSON.parse(body).variables.tweet_id || ''); } catch (e) { return ''; }
  }

  function folderOf(url) {
    try {
      const v = JSON.parse(new URL(url, location.origin).searchParams.get('variables') || '{}');
      for (const k of Object.keys(v)) if (/collection|folder/i.test(k) && /^\d+$/.test(String(v[k]))) return String(v[k]);
    } catch (e) {}
    return '';
  }
  // Variável com nome inesperado: a pasta é a da página aberta (/i/bookmarks/<id>).
  function pathFolder() {
    const m = /\/bookmarks\/(\d+)/.exec(location.pathname);
    return m ? m[1] : '';
  }

  function pick(headers) {
    const out = {};
    for (const k of KEEP) if (headers && headers[k]) out[k] = headers[k];
    return out;
  }

  // rid: número do pedido quando a página foi pedida pela sincronização (0 = pedido da própria página).
  function handle(url, text, body, headers, rid) {
    const op = opOf(url);
    if (!op) return;
    if (headers && headers.authorization) auth = pick(headers);
    if (op === 'CreateBookmark' || op === 'DeleteBookmark') {
      const id = typeof body === 'string' ? tweetIdFrom(body) : '';
      if (!/^\d+$/.test(id)) return;
      if (op === 'DeleteBookmark') post({ kind: 'deleted', id });
      else post({ kind: 'created', id, tweet: cache.get(id) || null });
      return;
    }
    if (typeof text !== 'string' || text.length < 20) { if (rid) post({ kind: 'bookmarks', rid, ok: false, tweets: [] }); return; }
    let json;
    try { json = JSON.parse(text); } catch (e) { if (rid) post({ kind: 'bookmarks', rid, ok: false, tweets: [] }); return; }
    const tweets = P.extractTweets(json);
    if (localStorage.getItem('xsc-debug')) console.debug('[kipa]', op, tweets.length, json);
    post({ kind: 'seen', op, n: tweets.length });
    // Resposta de salvos fora do esperado: guarda um trecho para o parser poder ser corrigido depois.
    const reason = P.sampleReason(op, tweets, text);
    if (reason && !sampled.has(reason)) { sampled.add(reason); post({ kind: 'sample', op, reason, text: text.slice(0, 30000) }); }
    if (/Bookmark/.test(op)) {
      const folders = P.extractFolders(json);
      if (folders.length) post({ kind: 'folders', items: folders });
      const timeline = text.includes('"instructions"');
      if (!timeline) { if (rid) post({ kind: 'bookmarks', rid, ok: false, tweets: [] }); return; }
      const folder = folderOf(url) || (/Folder|Collection/i.test(op) ? pathFolder() : '');
      if (!rid && headers) templates.set(folder, { url: String(url), headers: pick(headers) });
      post({ kind: 'bookmarks', rid: rid || 0, ok: true, op, folder, tweets, cursor: P.bottomCursor(json), entries: P.entryCount(json) });
    } else {
      if (rid) post({ kind: 'bookmarks', rid, ok: false, tweets: [] });
      for (const t of tweets) cache.set(t.id, t);
      while (cache.size > 3000) cache.delete(cache.keys().next().value);
    }
  }

  function csrf() {
    const m = /(?:^|;\s*)ct0=([^;]+)/.exec(document.cookie || '');
    return m ? m[1] : '';
  }

  // Próxima página de uma lista de salvos, a partir do pedido que a própria página fez.
  async function page(folder, cursor, rid) {
    const tpl = templates.get(folder || '');
    if (!tpl || !cursor) { post({ kind: 'bookmarks', rid, ok: false, tweets: [], reason: 'sem modelo' }); return; }
    const u = new URL(tpl.url, location.origin);
    let vars;
    try { vars = JSON.parse(u.searchParams.get('variables') || '{}'); } catch (e) { vars = {}; }
    vars.cursor = cursor;
    u.searchParams.set('variables', JSON.stringify(vars));
    const base = Object.assign({}, tpl.headers);
    const token = csrf();
    if (token) base['x-csrf-token'] = token;
    // 1ª tentativa com os cabeçalhos como a página mandou; 2ª sem o identificador de transação.
    const tries = [base, Object.assign({}, base, { 'x-client-transaction-id': undefined })];
    for (let i = 0; i < tries.length; i++) {
      const headers = {};
      for (const k in tries[i]) if (tries[i][k]) headers[k] = tries[i][k];
      try {
        const res = await origFetch.call(window, u.toString(), { method: 'GET', headers, credentials: 'include' });
        if (res.ok) { handle(u.toString(), await res.text(), null, null, rid); return; }
        if (i === tries.length - 1) post({ kind: 'bookmarks', rid, ok: false, tweets: [], reason: 'http ' + res.status });
      } catch (e) {
        if (i === tries.length - 1) post({ kind: 'bookmarks', rid, ok: false, tweets: [], reason: 'rede' });
      }
    }
  }

  // Id da operação DeleteBookmark: o que a página já usou, senão o que está no código dela.
  async function deleteOpId() {
    if (opIds.has('DeleteBookmark')) return opIds.get('DeleteBookmark');
    const srcs = [...document.querySelectorAll('script[src]')].map((s) => s.src).filter((s) => /\/(main|bundle|shared)[^/]*\.js/.test(s)).slice(0, 6);
    for (const src of srcs) {
      try {
        const text = await (await origFetch.call(window, src, { credentials: 'omit' })).text();
        const m = /queryId:"([A-Za-z0-9_-]{10,40})",operationName:"DeleteBookmark"/.exec(text);
        if (m) { opIds.set('DeleteBookmark', m[1]); return m[1]; }
      } catch (e) {}
    }
    return 'Wlmlj2-xzyS1GN3a6cj-mQ'; // valor conhecido há anos; só vale se a busca acima falhar
  }

  async function unsave(id, rid) {
    const fail = (reason) => post({ kind: 'unsaveDone', rid, id, ok: false, reason });
    if (!/^\d+$/.test(String(id))) return fail('id inválido');
    if (!auth) return fail('sem sessão');
    try {
      const qid = await deleteOpId();
      const headers = { 'content-type': 'application/json' };
      for (const k in auth) if (k !== 'x-client-transaction-id' && auth[k]) headers[k] = auth[k];
      const token = csrf();
      if (token) headers['x-csrf-token'] = token;
      const res = await origFetch.call(window, '/i/api/graphql/' + qid + '/DeleteBookmark', {
        method: 'POST', headers, credentials: 'include', body: JSON.stringify({ variables: { tweet_id: String(id) }, queryId: qid }),
      });
      if (!res.ok) return fail('http ' + res.status);
      const j = await res.json().catch(() => null);
      if (j && j.errors && j.errors.length) return fail(String(j.errors[0].message || 'erro do X').slice(0, 120));
      post({ kind: 'unsaveDone', rid, id: String(id), ok: true });
    } catch (e) { fail('rede'); }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.source !== CMD || typeof d.rid !== 'number') return;
    if (d.cmd === 'page') page(String(d.folder || ''), String(d.cursor || ''), d.rid);
    else if (d.cmd === 'unsave') unsave(d.id, d.rid);
    else if (d.cmd === 'ready') post({ kind: 'ready', rid: d.rid, auth: !!auth });
  });

  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (opOf(url)) {
        const body = init && typeof init.body === 'string' ? init.body : null;
        const headers = {};
        try { new Headers((init && init.headers) || (input && input.headers) || {}).forEach((v, k) => { headers[k.toLowerCase()] = v; }); } catch (e) {}
        p.then((res) => res.clone().text().then((t) => handle(url, t, body, headers, 0))).catch(() => {});
      }
    } catch (e) {}
    return p;
  };

  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  const XH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__xscUrl = url;
    this.__xscHeaders = {};
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try { if (this.__xscHeaders) this.__xscHeaders[String(k).toLowerCase()] = String(v); } catch (e) {}
    return XH.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const url = this.__xscUrl;
      if (opOf(url)) {
        this.addEventListener('load', () => {
          try {
            const t = this.responseType === '' || this.responseType === 'text' ? this.responseText
              : this.responseType === 'json' ? JSON.stringify(this.response) : null;
            handle(url, t, typeof body === 'string' ? body : null, this.__xscHeaders, 0);
          } catch (e) {}
        });
      }
    } catch (e) {}
    return XS.apply(this, arguments);
  };
})();

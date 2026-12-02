// IndexedDB compartilhado entre o service worker e a página do canvas (mesma origem).
(function (root) {
  const NAME = 'kipa';
  const OLD = 'salvos-canvas'; // banco de antes da troca de nome
  let dbp = null;

  function openDb(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('tweets', { keyPath: 'id' });
        req.result.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // Quem já usava a extensão tem tudo no banco antigo. Na primeira abertura o conteúdo é copiado para o novo,
  // uma vez só. A trava impede que o service worker e a página copiem ao mesmo tempo, e ninguém lê o banco
  // novo antes de a cópia terminar. O banco antigo não é apagado.
  async function adopt(db) {
    const flag = () => wrap(db.transaction('meta').objectStore('meta').get('adopted'));
    if (await flag()) return;
    const run = async () => {
      if (await flag()) return;
      let rows = [], metas = [];
      const names = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
      if (names.includes(OLD)) {
        const old = await openDb(OLD);
        const tx = old.transaction(['tweets', 'meta']);
        const ms = tx.objectStore('meta');
        const [t, keys, vals] = await Promise.all([wrap(tx.objectStore('tweets').getAll()), wrap(ms.getAllKeys()), wrap(ms.getAll())]);
        rows = t; metas = keys.map((k, i) => [k, vals[i]]);
        old.close();
      }
      const tx = db.transaction(['tweets', 'meta'], 'readwrite');
      for (const r of rows) tx.objectStore('tweets').put(r);
      for (const [k, v] of metas) tx.objectStore('meta').put(v, k);
      tx.objectStore('meta').put(Date.now(), 'adopted');
      await done(tx);
    };
    if (root.navigator && root.navigator.locks) await root.navigator.locks.request('kipa-adopt', run); else await run();
  }

  function open() {
    if (!dbp) dbp = openDb(NAME).then(async (db) => { await adopt(db); return db; });
    return dbp;
  }

  const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
  const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

  async function all() {
    const db = await open();
    return wrap(db.transaction('tweets').objectStore('tweets').getAll());
  }

  function safeUrl(u) { return typeof u === 'string' && /^https:\/\//.test(u) ? u : ''; }

  function mediaHost(u) {
    try { const h = new URL(u); return h.protocol === 'https:' && (h.hostname === 'twimg.com' || h.hostname.endsWith('.twimg.com')); } catch (e) { return false; }
  }

  function clean(t) {
    t.url = safeUrl(t.url) || 'https://x.com/i/status/' + t.id;
    t.avatar = safeUrl(t.avatar);
    t.media = (t.media || []).filter((m) => m && safeUrl(m.thumb)).slice(0, 8);
    for (const m of t.media) if (m.video && !mediaHost(m.video)) delete m.video;
    t.links = (t.links || []).filter(safeUrl).slice(0, 8);
    if (t.quoted && typeof t.quoted === 'object') {
      t.quoted.avatar = safeUrl(t.quoted.avatar);
      t.quoted.media = (Array.isArray(t.quoted.media) ? t.quoted.media : []).filter((m) => m && safeUrl(m.thumb)).slice(0, 4);
      for (const m of t.quoted.media) if (m.video && !mediaHost(m.video)) delete m.video;
    }
    if (t.card && typeof t.card === 'object') { t.card.image = safeUrl(t.card.image); t.card.url = safeUrl(t.card.url); }
    return t;
  }

  // Junta posts novos aos existentes. Categoria escolhida à mão nunca é sobrescrita.
  async function upsert(list) {
    const db = await open();
    const tx = db.transaction('tweets', 'readwrite');
    const store = tx.objectStore('tweets');
    let added = 0, changedN = 0;
    const now = Date.now();
    for (const inc of list) {
      if (!inc || !/^\d+$/.test(String(inc.id))) continue;
      const cur = await wrap(store.get(inc.id));
      const stub = !inc.text && !(inc.media && inc.media.length) && !inc.handle;
      let t;
      if (!cur) {
        t = clean(Object.assign({}, inc));
        t.savedAt = inc.savedAt || now;
        added++;
      } else if (stub || (inc.partial && !cur.partial)) {
        continue; // dado importado (texto cortado) nunca sobrescreve o lido do X
      } else {
        t = clean(Object.assign({}, cur, inc, {
          savedAt: cur.savedAt,
          order: inc.order || cur.order,
          avatar: inc.avatar || cur.avatar,
          category: cur.category,
          categoryManual: cur.categoryManual,
          folders: cur.folders,
          folderCat: cur.folderCat,
        }));
        if (!inc.partial) delete t.partial;
      }
      // Ordem de quem manda na categoria: escolha manual, depois pasta do X, depois o classificador.
      if (!t.categoryManual) t.category = inc.categoryManual && inc.category ? inc.category : (t.folderCat || root.XSCCat.classify(t));
      if (inc.categoryManual && inc.category) t.categoryManual = true;
      if (cur) {
        t.updatedAt = cur.updatedAt;
        if (JSON.stringify(t) === JSON.stringify(cur)) continue; // releitura sem novidade não regrava
      }
      t.updatedAt = now;
      changedN++;
      store.put(t);
    }
    await done(tx);
    return { added, changed: changedN };
  }

  async function patch(id, fields) {
    const db = await open();
    const tx = db.transaction('tweets', 'readwrite');
    const store = tx.objectStore('tweets');
    const cur = await wrap(store.get(id));
    if (cur) store.put(Object.assign(cur, fields, { updatedAt: Date.now() }));
    await done(tx);
  }

  async function remove(id) {
    const db = await open();
    const tx = db.transaction('tweets', 'readwrite');
    tx.objectStore('tweets').delete(id);
    await done(tx);
  }

  // Várias mudanças numa transação só: patches = { id: campos }, removes = [ids].
  async function bulk(patches, removes) {
    const db = await open();
    const tx = db.transaction('tweets', 'readwrite');
    const store = tx.objectStore('tweets');
    const now = Date.now();
    for (const id of Object.keys(patches || {})) {
      const cur = await wrap(store.get(id));
      if (cur) store.put(Object.assign(cur, patches[id], { updatedAt: now }));
    }
    for (const id of removes || []) store.delete(id);
    await done(tx);
  }

  async function getMeta(key) {
    const db = await open();
    return wrap(db.transaction('meta').objectStore('meta').get(key));
  }

  async function setMeta(key, value) {
    const db = await open();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    await done(tx);
  }

  root.XSCDB = { all, upsert, patch, remove, bulk, getMeta, setMeta };
})(typeof globalThis !== 'undefined' ? globalThis : this);

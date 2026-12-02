importScripts('lib/categorize.js', 'lib/db.js', 'lib/sync.js');

const CANVAS = chrome.runtime.getURL('canvas/index.html');
const NICE = 'https://kipa.localhost';
const ports = new Set();
const BOOKMARKS = 'https://x.com/i/bookmarks';
const HOST = 'com.kipa.host';
const QUICK_EVERY_MIN = 180;

const fromX = (sender) => !!sender.tab && /^https:\/\/(x|twitter)\.com\//.test(sender.url || '');
const fromNice = (sender) => sender.origin === NICE || (sender.url || '').startsWith(NICE + '/');
const fromCanvas = (sender) => (sender.url || '').startsWith(CANVAS) || fromNice(sender);
// Cada mudança sobe um número de revisão. O worker dorme e perde as portas abertas; ao reconectar,
// o canvas compara a revisão e recarrega só se perdeu alguma coisa.
const changed = async (extra) => {
  const { rev = 0 } = await chrome.storage.session.get('rev');
  await chrome.storage.session.set({ rev: rev + 1 });
  const msg = Object.assign({ type: 'xsc:changed', rev: rev + 1 }, extra);
  for (const p of ports) { try { p.postMessage(msg); } catch (e) { ports.delete(p); } }
  return chrome.runtime.sendMessage(msg).catch(() => {});
};

// Endereço do canvas: o servidor com nome, se estiver no ar; senão, a página interna da extensão.
async function canvasUrl() {
  try {
    const r = await fetch(NICE + '/ping', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (r.ok && (await r.text()) === 'kipa') return NICE + '/';
  } catch (e) {}
  return CANVAS;
}

async function openCanvas() {
  const { canvasTabId } = await chrome.storage.session.get('canvasTabId');
  if (canvasTabId) {
    try {
      const tab = await chrome.tabs.update(canvasTabId, { active: true });
      if (tab) { chrome.windows.update(tab.windowId, { focused: true }).catch(() => {}); return; }
    } catch (e) {}
  }
  const tab = await chrome.tabs.create({ url: await canvasUrl() });
  await chrome.storage.session.set({ canvasTabId: tab.id });
}

// ---------- sincronização ----------
// Uma aba de fundo em x.com conduz a leitura (src/bridge.js): pede página por página, para depois de
// 5 posts seguidos já conhecidos e, de vez em quando, vai mais fundo ou lê tudo. O que não aparece
// mais na faixa lida saiu dos salvos e sai do canvas. Depois da lista geral vêm as pastas.
// id -> posição conhecida na lista. `drift` conta se a posição que o X manda agora bate com a guardada:
// a faxina parcial depende de essa posição ser estável entre leituras.
const knownIds = { set: null, same: 0, diff: 0 };
async function known() {
  if (!knownIds.set) knownIds.set = new Map((await XSCDB.all()).map((t) => [t.id, t.order || '']));
  return knownIds.set;
}

// kind: 'auto' (alarme), 'manual' (botão), 'full' (conferir tudo), 'install'.
async function startSync(kind) {
  const { sync } = await chrome.storage.session.get('sync');
  if (sync) {
    try { await chrome.tabs.get(sync.tabId); return false; } catch (e) {} // já tem uma em andamento
  }
  const { runs = 0, lastFull = 0 } = await chrome.storage.local.get(['runs', 'lastFull']);
  const plan = kind === 'full' || kind === 'install' ? { full: true, minDepth: 0 }
    : kind === 'manual' ? { full: false, minDepth: 60 }
    : XSCSync.planDepth(runs + 1, (Date.now() - lastFull) / 86400000);
  const job = { mode: 'smart', folder: '', full: plan.full, minDepth: plan.minDepth };
  knownIds.set = null; knownIds.same = 0; knownIds.diff = 0;
  const tab = await chrome.tabs.create({ url: BOOKMARKS, active: false });
  await chrome.storage.session.set({ sync: { tabId: tab.id, kind, job, queue: null, startedAt: Date.now(), count: 0, removed: 0, complete: false, withFolders: plan.full || (runs + 1) % 4 === 0, note: '' } });
  await chrome.storage.local.set({ lastAttempt: Date.now(), runs: runs + 1 });
  // Prazo: sem login ou sem resposta, a aba não fica órfã.
  chrome.alarms.create('xsc-sync-timeout', { delayInMinutes: plan.full ? 12 : 2 });
  return true;
}

async function trash(posts) {
  if (!posts.length) return;
  const old = (await XSCDB.getMeta('removed')) || [];
  const now = Date.now();
  await XSCDB.setMeta('removed', old.concat(posts.map((t) => Object.assign({}, t, { removedAt: now }))).slice(-300));
}

// Uma etapa terminou (lista geral ou uma pasta). Decide a próxima ou encerra.
async function stepDone(msg) {
  const { sync } = await chrome.storage.session.get('sync');
  if (!sync) return;
  const job = sync.job;
  const seen = Array.isArray(msg.seen) ? msg.seen.filter((s) => s && /^\d+$/.test(String(s.id))).slice(0, 20000) : [];
  if (job.mode === 'smart' && !job.folder) {
    sync.count = msg.count | 0;
    sync.okMain = msg.ok !== false;
    sync.diag = { path: 'direta', reason: String(msg.reason || '').slice(0, 60), ops: msg.ops && typeof msg.ops === 'object' ? msg.ops : null, same: knownIds.same, diff: knownIds.diff, folders: {} };
    // A leitura direta não funcionou (X recusou a paginação, ou a lista nem carregou na aba escondida)
    // numa conferência pedida pela pessoa ou na instalação: cai para a rolagem em aba visível, uma vez.
    if ((msg.pagerFailed || msg.ok === false) && job.full && sync.kind !== 'auto' && !sync.triedScroll) {
      sync.triedScroll = true;
      sync.job = { mode: 'scroll' };
      sync.note = 'leitura direta recusada (' + String(msg.reason || '').slice(0, 40) + '); usando rolagem';
      await chrome.storage.session.set({ sync });
      chrome.alarms.create('xsc-sync-timeout', { delayInMinutes: 20 });
      await chrome.tabs.update(sync.tabId, { url: BOOKMARKS, active: true }).catch(() => {});
      return;
    }
    if (msg.ok !== false && seen.length) {
      const posts = await XSCDB.all();
      const { lastFull = 0 } = await chrome.storage.local.get('lastFull');
      // Faxina parcial só depois de uma leitura inteira nesta versão (posições antigas podem ter vindo de
      // outra lista) e só se a posição que o X manda continuar batendo com a guardada.
      const unstable = !msg.complete && (!lastFull || knownIds.diff > Math.max(2, knownIds.same * 0.1));
      const r = unstable ? { gone: [], suspicious: false, wouldRemove: 0 } : XSCSync.reconcile(posts, seen, !!msg.complete, sync.startedAt);
      if (unstable && lastFull) sync.note = 'a ordem da lista mudou no X; a faxina fica para a conferência inteira';
      sync.diag.wouldRemove = r.wouldRemove;
      if (r.gone.length) {
        const gone = new Set(r.gone);
        await trash(posts.filter((t) => gone.has(t.id)));
        await XSCDB.bulk({}, r.gone);
        knownIds.set = null;
        sync.removed = r.gone.length;
      }
      if (r.suspicious) sync.note = r.wouldRemove + ' posts não apareceram na leitura; por segurança nada foi tirado';
      if (msg.complete) { sync.complete = true; await chrome.storage.local.set({ lastFull: Date.now() }); }
    }
    if (msg.pagerFailed && !sync.note) sync.note = 'leitura parou cedo: ' + String(msg.reason || '').slice(0, 40);
    const folders = (await XSCDB.getMeta('folders')) || [];
    sync.queue = msg.ok !== false && sync.withFolders ? folders.map((f) => f.id) : [];
  } else if (job.mode === 'smart' && job.folder) {
    if (msg.ok !== false && msg.complete) {
      const m = (await XSCDB.getMeta('folderPosts')) || {};
      m[job.folder] = seen.map((s) => String(s.id));
      await XSCDB.setMeta('folderPosts', m);
    }
    if (sync.diag) sync.diag.folders[job.folder] = msg.ok === false ? 'não carregou' : (msg.complete ? '' : 'incompleta: ') + seen.length;
    // Aplica pasta por pasta: se a leitura for interrompida, o que já foi lido fica.
    if (msg.ok !== false && msg.complete) await applyFolders();
  } else if (job.mode === 'scroll') {
    sync.count = msg.count | 0;
    sync.okMain = msg.ok !== false;
    if (sync.diag) sync.diag.path = 'rolagem';
    sync.queue = [];
  }
  const next = (sync.queue || []).shift();
  if (next) {
    sync.job = { mode: 'smart', folder: next, full: true, minDepth: 0 };
    await chrome.storage.session.set({ sync });
    await progress(sync);
    chrome.alarms.create('xsc-sync-timeout', { delayInMinutes: 5 }); // prazo por etapa
    await chrome.tabs.update(sync.tabId, { url: BOOKMARKS + '/' + next }).catch(() => {});
    return;
  }
  await chrome.storage.session.set({ sync });
  if (sync.withFolders) await applyFolders();
  await finishSync(sync.okMain !== false);
}

// Pastas do X viram categorias. Ordem de quem manda: escolha manual, pasta, classificador.
async function applyFolders() {
  const folders = (await XSCDB.getMeta('folders')) || [];
  const members = (await XSCDB.getMeta('folderPosts')) || {};
  if (!folders.length) return;
  const custom = (await XSCDB.getMeta('cats')) || [];
  let catsChanged = false;
  const catOf = {};
  for (const f of folders) {
    const fc = XSCSync.folderCategory(f, XSCCat.CATEGORIES.concat(custom));
    if (fc.create) { custom.push(Object.assign(fc.create, { color: CAT_COLORS[custom.length % CAT_COLORS.length] })); catsChanged = true; }
    catOf[f.id] = fc.id;
  }
  if (catsChanged) await XSCDB.setMeta('cats', custom);
  const byPost = new Map();
  for (const f of folders) for (const id of members[f.id] || []) { if (!byPost.has(id)) byPost.set(id, []); byPost.get(id).push(f.id); }
  const patches = {};
  for (const t of await XSCDB.all()) {
    const fs = byPost.get(t.id) || [];
    const folderCat = fs.length ? catOf[fs[0]] : '';
    if (JSON.stringify(t.folders || []) === JSON.stringify(fs) && (t.folderCat || '') === folderCat) continue;
    const p = { folders: fs, folderCat };
    if (!t.categoryManual) p.category = folderCat || XSCCat.classify(t);
    patches[t.id] = p;
  }
  if (Object.keys(patches).length) await XSCDB.bulk(patches, []);
}

// Andamento da leitura, gravado a cada etapa: o arquivo de estado mostra o meio do caminho.
async function progress(sync) {
  const total = sync.diag ? Object.keys(sync.diag.folders).length + (sync.queue || []).length + (sync.job && sync.job.folder ? 1 : 0) : 0;
  await chrome.storage.local.set({ syncProgress: { at: Date.now(), mode: sync.kind, step: sync.job && sync.job.folder ? 'pastas' : 'lista', foldersDone: sync.diag ? Object.keys(sync.diag.folders).length : 0, foldersTotal: total } });
  scheduleExport();
}

// A leitura parou antes do fim (prazo estourou ou a aba foi fechada). Se a lista geral já tinha
// sido lida, o que foi feito vale: fica registrado como leitura boa, com a observação.
async function endEarly(why) {
  const { sync } = await chrome.storage.session.get('sync');
  if (!sync || sync.kind === 'act') return;
  if (sync.okMain && sync.diag) {
    const left = (sync.queue || []).length + (sync.job && sync.job.folder ? 1 : 0);
    sync.note = [sync.note, why + (left ? '; faltaram ' + left + ' pastas' : '')].filter(Boolean).join('. ');
    await chrome.storage.session.set({ sync });
    if (sync.withFolders) await applyFolders();
    await finishSync(true);
  } else {
    sync.note = [sync.note, why].filter(Boolean).join('. ');
    await chrome.storage.session.set({ sync });
    await finishSync(false);
  }
}

async function finishSync(ok) {
  const { sync } = await chrome.storage.session.get('sync');
  if (!sync) return;
  await chrome.storage.session.remove('sync');
  await chrome.storage.local.remove('syncProgress');
  chrome.alarms.clear('xsc-sync-timeout');
  await chrome.tabs.remove(sync.tabId).catch(() => {});
  const { fails = 0 } = await chrome.storage.local.get('fails');
  await chrome.storage.local.set(ok ? { fails: 0, lastOk: Date.now() } : { fails: Math.min(fails + 1, 4) });
  // Resumo da leitura, para o canvas mostrar o que aconteceu sem ninguém abrir console.
  await chrome.storage.local.set({ lastSync: { at: Date.now(), version: chrome.runtime.getManifest().version, mode: sync.kind, ok: !!ok, count: sync.count | 0, complete: !!sync.complete, removed: sync.removed | 0, note: sync.note || '', diag: sync.diag || null } });
  changed({ syncDone: true, count: sync.count | 0, removed: sync.removed | 0, ok: !!ok });
  if (sync.kind === 'install') await openCanvas();
  scheduleExport();
}

// Tirar dos salvos no X, a pedido do canvas.
async function startUnsave(ids) {
  const { sync } = await chrome.storage.session.get('sync');
  if (sync) {
    try { await chrome.tabs.get(sync.tabId); return { ok: false, reason: 'Há uma sincronização em andamento. Tente de novo em instantes.' }; } catch (e) {}
  }
  const tab = await chrome.tabs.create({ url: BOOKMARKS, active: false });
  await chrome.storage.session.set({ sync: { tabId: tab.id, kind: 'act', job: { mode: 'act', unsave: ids }, startedAt: Date.now() } });
  chrome.alarms.create('xsc-sync-timeout', { delayInMinutes: 1.5 });
  return { ok: true };
}

async function actDone(results) {
  const { sync } = await chrome.storage.session.get('sync');
  if (!sync || sync.kind !== 'act') return;
  await chrome.storage.session.remove('sync');
  chrome.alarms.clear('xsc-sync-timeout');
  await chrome.tabs.remove(sync.tabId).catch(() => {});
  const asked = new Set(sync.job.unsave);
  const done = (Array.isArray(results) ? results : []).filter((r) => r && r.ok && asked.has(r.id)).map((r) => r.id);
  if (done.length) {
    const gone = new Set(done);
    await trash((await XSCDB.all()).filter((t) => gone.has(t.id)));
    await XSCDB.bulk({}, done);
    knownIds.set = null;
    scheduleExport();
  }
  const failed = (Array.isArray(results) ? results : []).filter((r) => r && !r.ok);
  changed({ unsaved: done, unsaveFailed: failed.map((r) => ({ id: String(r.id), reason: String(r.reason || '').slice(0, 80) })) });
}

async function maybeQuickSync(minGapMin) {
  const { lastAttempt = 0, fails = 0, installedSync } = await chrome.storage.local.get(['lastAttempt', 'fails', 'installedSync']);
  if (!installedSync) return;
  // Cada falha seguida dobra a espera (até 16x), para não ficar abrindo aba à toa sem login.
  const gap = Math.max(minGapMin, fails ? QUICK_EVERY_MIN * Math.pow(2, fails - 1) : 0) * 60000;
  if (Date.now() - lastAttempt >= gap) await startSync('auto');
}

chrome.runtime.onInstalled.addListener(async (info) => {
  chrome.alarms.create('xsc-quick', { periodInMinutes: QUICK_EVERY_MIN });
  if (info.reason === 'install') {
    // Banco vazio e arquivo local já existente (reinstalação): recupera posts e categorias manuais dele.
    try {
      if (!(await XSCDB.all()).length) {
        const r = await fetch(NICE + '/kipa.json', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (r.ok) { const j = await r.json(); if (Array.isArray(j.tweets)) await XSCDB.upsert(j.tweets); }
      }
    } catch (e) {}
    await chrome.storage.local.set({ installedSync: true });
    await startSync('install');
  }
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('xsc-quick', { periodInMinutes: QUICK_EVERY_MIN });
  maybeQuickSync(30);
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'xsc-quick') maybeQuickSync(QUICK_EVERY_MIN - 5);
  else if (alarm.name === 'xsc-sync-timeout') {
    const { sync } = await chrome.storage.session.get('sync');
    if (sync && sync.kind === 'act') { await actDone([]); changed({ unsaved: [], unsaveFailed: sync.job.unsave.map((id) => ({ id, reason: 'o X não respondeu' })) }); }
    else endEarly('a leitura passou do prazo');
  }
  else if (alarm.name === 'xsc-export') exportToHost();
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { sync } = await chrome.storage.session.get('sync');
  if (!sync || sync.tabId !== tabId) return;
  if (sync.kind === 'act') { await chrome.storage.session.remove('sync'); chrome.alarms.clear('xsc-sync-timeout'); }
  else await endEarly('a aba da leitura foi fechada antes do fim');
});
chrome.action.onClicked.addListener(openCanvas);

// ---------- arquivo local para agentes (host nativo avulso, sem processo residente) ----------
let exportTimer = 0;
function scheduleExport() {
  clearTimeout(exportTimer);
  exportTimer = setTimeout(exportToHost, 4000);
  chrome.alarms.create('xsc-export', { delayInMinutes: 0.5 }); // garante o envio se o worker dormir antes
}

const native = (msg) => new Promise((resolve) => {
  try {
    chrome.runtime.sendNativeMessage(HOST, msg, (res) => resolve(chrome.runtime.lastError ? null : res));
  } catch (e) { resolve(null); }
});

let exporting = false;
async function exportToHost() {
  clearTimeout(exportTimer);
  chrome.alarms.clear('xsc-export');
  if (exporting) return;
  exporting = true;
  try {
    const now = Date.now(); // lido antes do banco: o que mudar durante o envio vai no próximo
    const [tweets, layout, positions] = await Promise.all([XSCDB.all(), XSCDB.getMeta('layout'), XSCDB.getMeta('positions')]);
    const { exportedAt = 0, sample = null, lastSync = null, syncProgress = null } = await chrome.storage.local.get(['exportedAt', 'sample', 'lastSync', 'syncProgress']);
    const fp = (await XSCDB.getMeta('folderPosts')) || {};
    const status = { version: chrome.runtime.getManifest().version, at: new Date().toISOString(), lastSync, progress: syncProgress,
      folders: ((await XSCDB.getMeta('folders')) || []).map((f) => ({ id: f.id, name: f.name, posts: fp[f.id] ? fp[f.id].length : null })) };
    const custom = (await XSCDB.getMeta('cats')) || [];
    const canvas = {
      categories: XSCCat.CATEGORIES.concat(custom).map((c) => (c.folder ? { id: c.id, name: c.name, color: c.color, folder: c.folder } : { id: c.id, name: c.name, color: c.color })),
      folders: (await XSCDB.getMeta('folders')) || [],
      layout: layout || {},
      positions: positions || {},
    };
    // Manda só o que mudou desde o último envio, mais a lista de ids para o host apagar o que saiu.
    let res = await native({ op: 'sync', ids: tweets.map((t) => t.id), upsert: tweets.filter((t) => (t.updatedAt || 0) > exportedAt), canvas, debug: sample, status });
    if (res && res.ok && res.count !== tweets.length) res = await native({ op: 'replace', tweets, canvas, status });
    const ok = !!(res && res.ok);
    if (ok && sample) await chrome.storage.local.remove('sample');
    await chrome.storage.local.set(ok ? { exportedAt: now, hostOk: true, hostPath: res.path || '' } : { hostOk: false });
    if (ok && res.requests && await applyRequests(res.requests)) { changed({}); scheduleExport(); }
  } finally { exporting = false; }
}

// Pedidos deixados por agentes pela CLI: criar categoria e mover posts. Tudo validado aqui.
const CAT_COLORS = ['#c97bd1', '#6fb6d9', '#d98f6f', '#9ac46a', '#d9c26f', '#7f8fe0', '#d97f9f', '#6fd1b3'];
async function applyRequests(req) {
  let did = false;
  const custom = (await XSCDB.getMeta('cats')) || [];
  const known = new Set(XSCCat.CATEGORIES.concat(custom).map((c) => c.id));
  for (const c of Array.isArray(req.categories) ? req.categories.slice(0, 40) : []) {
    const id = String((c && c.id) || '').toLowerCase();
    if (!/^[a-z0-9-]{2,24}$/.test(id) || known.has(id)) continue;
    custom.push({ id, name: String(c.name || id).slice(0, 40), color: CAT_COLORS[custom.length % CAT_COLORS.length] });
    known.add(id);
    did = true;
  }
  if (did) await XSCDB.setMeta('cats', custom);
  const move = req.move && typeof req.move === 'object' ? req.move : {};
  for (const [id, cat] of Object.entries(move)) {
    if (!/^\d+$/.test(id) || !known.has(cat)) continue;
    await XSCDB.patch(id, { category: cat, categoryManual: true });
    did = true;
  }
  return did;
}

function handle(msg, sender, reply) {
  if (!msg || typeof msg.type !== 'string') return;
  (async () => {
    switch (msg.type) {
      case 'xsc:bookmarks': {
        if (!fromX(sender) || !Array.isArray(msg.tweets)) return;
        const ids = await known();
        const flags = msg.tweets.map((t) => ids.has(String(t && t.id)));
        // A posição dentro de uma pasta não é a posição na lista geral: não deixa uma sobrescrever a outra.
        const { sync: cur } = await chrome.storage.session.get('sync');
        const inFolder = !!msg.folder || !!(cur && sender.tab && cur.tabId === sender.tab.id && cur.job && cur.job.folder);
        if (inFolder) msg.folder = msg.folder || cur.job.folder;
        const list = inFolder ? msg.tweets.map((t) => Object.assign({}, t, { order: '' })) : msg.tweets;
        const r = await XSCDB.upsert(list);
        for (const t of msg.tweets) {
          if (!t || !/^\d+$/.test(String(t.id))) continue;
          const id = String(t.id), old = ids.get(id);
          if (!msg.folder && old && t.order) { if (old === String(t.order)) knownIds.same++; else knownIds.diff++; }
          if (!ids.has(id) || !msg.folder) ids.set(id, msg.folder ? '' : String(t.order || old || ''));
        }
        if (r.changed) { changed({ added: r.added }); scheduleExport(); }
        return { added: r.added, known: flags };
      }
      case 'xsc:wait': {
        if (!fromX(sender)) return;
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(msg.ms | 0, 5000))));
        return { ok: true };
      }
      case 'xsc:folders': {
        if (!fromX(sender) || !Array.isArray(msg.items)) return;
        const items = msg.items.filter((f) => f && /^\d+$/.test(String(f.id)) && typeof f.name === 'string').slice(0, 60).map((f) => ({ id: String(f.id), name: f.name.slice(0, 60) }));
        if (items.length) await XSCDB.setMeta('folders', items);
        return;
      }
      case 'xsc:unsave': {
        if (!fromCanvas(sender) || !Array.isArray(msg.ids)) return;
        const ids = msg.ids.map(String).filter((id) => /^\d+$/.test(id)).slice(0, 50);
        return ids.length ? startUnsave(ids) : { ok: false, reason: 'nada para tirar' };
      }
      case 'xsc:actDone': {
        const { sync } = await chrome.storage.session.get('sync');
        if (!fromX(sender) || !sync || sender.tab.id !== sync.tabId) return;
        await actDone(msg.results);
        return;
      }
      case 'xsc:created': {
        if (!fromX(sender) || !/^\d+$/.test(msg.id)) return;
        const t = msg.tweet && msg.tweet.id === msg.id ? msg.tweet : { id: msg.id };
        // Recém-salvo vai para o topo: uma posição acima do maior índice já visto na lista.
        let max = 0n;
        for (const x of await XSCDB.all()) { try { const v = BigInt(x.order || 0); if (v > max) max = v; } catch (e) {} }
        t.order = String(max > 0n ? max + 1n : BigInt(Date.now()));
        const r = await XSCDB.upsert([t]);
        if (r.changed) { changed({ added: r.added }); scheduleExport(); }
        return;
      }
      case 'xsc:deleted': {
        if (!fromX(sender) || !/^\d+$/.test(msg.id)) return;
        await XSCDB.remove(msg.id);
        if (knownIds.set) knownIds.set.delete(msg.id);
        changed({});
        scheduleExport();
        return;
      }
      case 'xsc:hello': {
        if (!fromCanvas(sender)) return;
        if (sender.tab) await chrome.storage.session.set({ canvasTabId: sender.tab.id });
        maybeQuickSync(10);
        scheduleExport(); // abrir o canvas também busca pedidos deixados por agentes
        const { hostOk, hostPath, lastSync } = await chrome.storage.local.get(['hostOk', 'hostPath', 'lastSync']);
        return { hostOk: !!hostOk, hostPath: hostPath || '', lastSync: lastSync || null, version: chrome.runtime.getManifest().version };
      }
      case 'xsc:sample': {
        if (fromX(sender) && typeof msg.text === 'string') {
          await chrome.storage.local.set({ sample: { at: new Date().toISOString(), op: String(msg.op).slice(0, 80), reason: String(msg.reason).slice(0, 80), text: msg.text.slice(0, 30000) } });
          scheduleExport();
        }
        return;
      }
      case 'xsc:exportSoon': {
        if (fromCanvas(sender)) scheduleExport();
        return;
      }
      case 'xsc:sync': {
        if (!fromCanvas(sender)) return;
        await chrome.storage.local.set({ installedSync: true });
        return { started: await startSync(msg.full ? 'full' : 'manual') };
      }
      case 'xsc:amISync': {
        const { sync } = await chrome.storage.session.get('sync');
        return { job: fromX(sender) && sync && sender.tab.id === sync.tabId ? sync.job : null };
      }
      case 'xsc:syncDone': {
        const { sync } = await chrome.storage.session.get('sync');
        if (!fromX(sender) || !sync || sender.tab.id !== sync.tabId) return;
        await stepDone(msg);
        return;
      }
    }
  })().then((r) => reply(r), () => reply());
  return true;
}
chrome.runtime.onMessage.addListener(handle);

// ---------- canvas aberto em https://kipa.localhost ----------
const DB_METHODS = { all: false, getMeta: false, upsert: true, patch: true, remove: true, bulk: true, setMeta: false };
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (!fromNice(sender) || !msg || typeof msg.type !== 'string') return;
  if (msg.type === 'xsc:ping') { reply({ ok: true }); return; }
  if (msg.type === 'xsc:db') {
    if (!(msg.method in DB_METHODS) || !Array.isArray(msg.args)) { reply({ ok: false, error: 'método inválido' }); return; }
    XSCDB[msg.method](...msg.args).then(
      (value) => { if (DB_METHODS[msg.method]) scheduleExport(); reply({ ok: true, value }); },
      (e) => reply({ ok: false, error: String(e).slice(0, 200) }));
    return true;
  }
  return handle(msg, sender, reply);
});
chrome.runtime.onConnectExternal.addListener((port) => {
  if (!fromNice(port.sender)) { port.disconnect(); return; }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  chrome.storage.session.get('rev').then(({ rev = 0 }) => { try { port.postMessage({ type: 'xsc:rev', rev }); } catch (e) {} });
});

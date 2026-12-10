// Liga o canvas à extensão em três situações:
//  'page': aberto como página da própria extensão;
//  'web':  aberto em https://kipa.localhost com a extensão instalada (fala com ela por mensagem);
//  'file': sem extensão neste navegador (agente, outro perfil): só leitura a partir de /kipa.json.
(() => {
  // Id da versão da Chrome Web Store e id fixo da cópia de desenvolvimento (campo key do manifest).
  const EXT_IDS = ['cmaafpfpdkmmpnldbaplddkdlemfcmoo', 'lkfnopdbbhjcnlkbbiobegoegjmimhhb'];
  let EXT_ID = EXT_IDS[0];
  const rt = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime : null;
  const listeners = [];
  const emit = (m) => { if (m && m.type === 'xsc:changed') for (const f of listeners) f(m); };
  const Ext = { mode: 'file', send: () => Promise.resolve(undefined), onChanged: (f) => listeners.push(f), ready: null };

  function memoryDb(rows, meta) {
    const map = new Map(rows.map((t) => [t.id, t]));
    return {
      all: async () => [...map.values()],
      upsert: async (list) => {
        let added = 0;
        for (const t of list) {
          if (!t || map.has(t.id)) continue;
          if (!t.category) t.category = globalThis.XSCCat.classify(t);
          map.set(t.id, t); added++;
        }
        return { added, changed: added };
      },
      patch: async (id, f) => { if (map.has(id)) Object.assign(map.get(id), f); },
      remove: async (id) => { map.delete(id); },
      getMeta: async (k) => meta[k],
      setMeta: async (k, v) => { meta[k] = v; },
    };
  }

  async function useFile() {
    Ext.mode = 'file';
    let rows = [], meta = {};
    try {
      const r = await fetch('/kipa.json', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); rows = j.tweets || []; meta.layout = j.layout || undefined;
        // Categorias criadas por pasta do X ou por agente vêm no arquivo; sem isto caíam todas em "Outros".
        const native = new Set(globalThis.XSCCat.CATEGORIES.map((c) => c.id));
        meta.cats = (Array.isArray(j.categories) ? j.categories : []).filter((c) => c && c.id && c.name && !native.has(c.id)).map((c) => ({ id: String(c.id), name: String(c.name), color: String(c.color || '#8a8a93') }));
      }
    } catch (e) {}
    globalThis.XSCDB = memoryDb(rows, meta);
  }

  function useWeb() {
    Ext.mode = 'web';
    Ext.send = (m) => new Promise((res) => {
      try { rt.sendMessage(EXT_ID, m, (r) => { void rt.lastError; res(r); }); } catch (e) { res(undefined); }
    });
    const call = (method, ...args) => Ext.send({ type: 'xsc:db', method, args }).then((r) => {
      if (!r || !r.ok) throw new Error((r && r.error) || 'a extensão não respondeu');
      return r.value;
    });
    globalThis.XSCDB = {
      all: () => call('all'), upsert: (l) => call('upsert', l), patch: (id, f) => call('patch', id, f),
      remove: (id) => call('remove', id), getMeta: (k) => call('getMeta', k), setMeta: (k, v) => call('setMeta', k, v),
    };
    // Canal aberto para a extensão avisar quando chegam posts novos; reconecta com espera crescente.
    let wait = 1000, lastRev = null;
    const onPort = (m) => {
      wait = 1000;
      if (!m) return;
      if (m.type === 'xsc:rev') { // reconexão: recarrega só se a revisão andou enquanto a porta esteve caída
        if (lastRev !== null && m.rev !== lastRev) emit({ type: 'xsc:changed' });
        lastRev = m.rev;
      } else { if (typeof m.rev === 'number') lastRev = m.rev; emit(m); }
    };
    const connect = () => {
      try {
        const port = rt.connect(EXT_ID, { name: 'xsc-canvas' });
        port.onMessage.addListener(onPort);
        port.onDisconnect.addListener(() => { void rt.lastError; wait = Math.min(wait * 2, 30000); setTimeout(connect, wait); });
      } catch (e) { wait = Math.min(wait * 2, 30000); setTimeout(connect, wait); }
    };
    connect();
  }

  if (rt && rt.id) {
    Ext.mode = 'page';
    Ext.send = (m) => rt.sendMessage(m);
    rt.onMessage.addListener(emit);
    Ext.ready = Promise.resolve();
  } else if (rt && rt.sendMessage) {
    // chrome.runtime existe na página, mas a extensão pode estar desligada: confirma antes de depender dela.
    Ext.ready = new Promise((res) => {
      let done = false;
      const fin = (ok) => { if (done) return; done = true; if (ok) { useWeb(); res(); } else useFile().then(res); };
      // Pergunta aos dois ids; fica com o primeiro que responder.
      let pending = EXT_IDS.length;
      for (const id of EXT_IDS) {
        try {
          rt.sendMessage(id, { type: 'xsc:ping' }, (r) => {
            void rt.lastError;
            if (r && r.ok && !done) { EXT_ID = id; fin(true); } else if (--pending === 0) fin(false);
          });
        } catch (e) { if (--pending === 0) fin(false); }
      }
      setTimeout(() => fin(false), 2500);
    });
  } else {
    Ext.ready = useFile();
  }
  globalThis.XSCExt = Ext;
})();

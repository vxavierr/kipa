// Regras da sincronização, sem navegador: quando parar de ler, quem saiu dos salvos e como
// uma pasta do X vira categoria. Roda no service worker, na página do X e no node (testes).
(function (root) {
  const big = (v) => { try { return BigInt(v || 0); } catch (e) { return 0n; } };

  // Leitura incremental: para depois de `stopAfter` posts seguidos que já estão no acervo,
  // desde que tenha lido pelo menos `minDepth`. `maxDepth` é o teto.
  function scanner(opts) {
    const stopAfter = opts.stopAfter || 5, minDepth = opts.minDepth || 0, maxDepth = opts.maxDepth || Infinity;
    let run = 0, scanned = 0;
    const done = () => scanned >= maxDepth || (run >= stopAfter && scanned >= minDepth);
    return {
      feed(flags) { for (const known of flags) { scanned++; run = known ? run + 1 : 0; } return done(); },
      done,
      get scanned() { return scanned; },
    };
  }

  // A profundidade varia de uma leitura para outra: quase sempre rasa, de vez em quando mais funda,
  // e inteira quando faz tempo. Assim o que foi tirado dos salvos lá no meio também some do canvas.
  function planDepth(run, daysSinceFull) {
    if (daysSinceFull >= 7 || run % 12 === 0) return { full: true, minDepth: 0 };
    if (run % 4 === 0) return { full: false, minDepth: 200 };
    if (run % 2 === 0) return { full: false, minDepth: 60 };
    return { full: false, minDepth: 0 };
  }

  // Quem saiu dos salvos. `seen` é a lista lida, em ordem e sem buracos desde o topo: [{ id, order }].
  // Leitura inteira: tudo o que não apareceu saiu. Leitura parcial: só vale para a faixa lida
  // (posts mais novos que o último lido). Post salvo depois de `since` nunca é tirado.
  function reconcile(posts, seen, complete, since) {
    const ids = new Set(seen.map((s) => s.id));
    let floor = null;
    for (const s of seen) { const o = big(s.order); if (o > 0n && (floor === null || o < floor)) floor = o; }
    const gone = [];
    for (const p of posts) {
      if (ids.has(p.id) || (since && (p.savedAt || 0) >= since)) continue;
      if (complete) gone.push(p.id);
      else if (floor !== null && big(p.order) > floor) gone.push(p.id);
    }
    // Sumir muita coisa de uma vez é mais provável ser resposta estranha do X do que faxina de verdade.
    const suspicious = gone.length > Math.max(25, Math.floor(posts.length * 0.3));
    return { gone: suspicious ? [] : gone, suspicious, wouldRemove: gone.length };
  }

  // Laço da leitura conduzida. io: { save(batch) -> [conhecido?], next(cursor) -> página|null, pause() }.
  // Página: { ok, tweets, cursor, entries }. Devolve o que o service worker precisa para reconciliar.
  async function runRead(job, first, io) {
    const seen = [];
    const have = new Set();
    const scan = scanner({ stopAfter: 5, minDepth: job.minDepth || 0, maxDepth: job.full ? Infinity : 400 });
    let complete = false, pagerFailed = false, count = 0, reason = '', lastCursor = '';
    let batch = first;
    for (let pages = 0; batch && pages < 500; pages++) {
      const fresh = batch.tweets.filter((t) => !have.has(t.id));
      const entries = typeof batch.entries === 'number' ? batch.entries : batch.tweets.length;
      if (!entries) { complete = true; break; }
      if (fresh.length) {
        count += fresh.length;
        const known = await io.save(fresh);
        for (const t of fresh) { have.add(t.id); seen.push({ id: t.id, order: t.order || '' }); }
        const stop = scan.feed(Array.isArray(known) && known.length === fresh.length ? known : fresh.map(() => false));
        if (stop && !job.full) break;
      }
      if (!batch.cursor) { complete = true; break; }
      if (batch.cursor === lastCursor) { pagerFailed = true; reason = 'cursor repetido'; break; }
      lastCursor = batch.cursor;
      await io.pause();
      const next = await io.next(batch.cursor);
      if (!next || !next.ok) { pagerFailed = true; reason = (next && next.reason) || 'sem resposta'; break; }
      batch = next;
    }
    return { count, complete, pagerFailed, reason, seen };
  }

  function slugify(name) {
    return String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/&/g, ' e ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  }

  // Pasta do X vira categoria. Se o nome bate com uma categoria que já existe ("IA & Agentes" e
  // "IA e agentes"), as duas são a mesma; senão nasce uma categoria com o nome da pasta.
  function folderCategory(folder, cats) {
    const slug = slugify(folder.name);
    const same = cats.find((c) => c.folder === folder.id) || cats.find((c) => c.id === slug || slugify(c.name) === slug);
    if (same) return { id: same.id, create: null };
    const id = slug.length >= 2 ? slug : 'pasta-' + folder.id.slice(-6);
    return { id, create: { id, name: folder.name.slice(0, 40), folder: folder.id } };
  }

  const api = { scanner, planDepth, reconcile, runRead, slugify, folderCategory };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.XSCSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

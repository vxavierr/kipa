// Canvas em profundidade: cada categoria é um plano num z diferente.
// Regra de performance: mover a câmera só troca o transform dos planos (um por
// categoria). Card nunca é reposicionado por frame; só entra e sai conforme a vista.
(() => {
  const Ext = globalThis.XSCExt;
  const DB = new Proxy({}, { get: (_, k) => globalThis.XSCDB[k] }); // o banco é escolhido depois de Ext.ready
  const Cat = globalThis.XSCCat;
  const Parse = globalThis.__xscParse;
  let inExtension = false;
  const params = new URLSearchParams(location.search);

  // ?px: só em teste, as imagens do X passam pelo servidor local (navegador de teste não tem rede).
  const px = params.has('px') ? (u) => String(u || '').replace('https://pbs.twimg.com/', '/px/') : (u) => u;

  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  const stage = $('#stage');
  const scene = $('#world');

  const CARD_W = 280, GAP = 16, HEAD = 64, CLUSTER_GAP = 160;
  const F = 1200;            // distância focal (igual ao perspective do CSS)
  const SPACING = 800;       // distância entre planos
  const S_LOD = 0.3;         // abaixo disso o plano vira um desenho único
  const S_FADE = 1.5, S_HIDE = 2.2; // plano que passa pela câmera some antes de ampliar demais
  const LOD_Q = 0.2;         // resolução do desenho distante
  const MOUNT_BUDGET = 18;   // cards novos por frame
  const TILT_MAX = 32;

  const state = {
    tweets: [],
    cats: Cat.CATEGORIES.map((c) => ({ id: c.id, name: c.name, color: c.color })),
    layout: { clusters: {}, free: {} },
    clusters: [],
    byId: new Map(),
    query: '',
    kind: '',      // filtro por tipo: '', photo, video, link
    filtering: false, // há busca ou filtro por tipo
    sort: 'recent',
    home: { x: 0, y: 0, z: -12000 },
  };
  const cam = { x: 0, y: 0, z: -12000, rx: 0, ry: 0 };
  const tgt = { x: 0, y: 0, z: -12000, rx: 0, ry: 0 };
  const stats = { mounted: 0, peak: 0 };

  // ---------- medidas do card (altura calculada, sem medir o DOM) ----------
  function textLines(text) {
    if (!text) return 0;
    let n = 0;
    for (const par of text.split('\n')) n += Math.max(1, Math.ceil(par.length / 34));
    return Math.min(9, n);
  }
  function measure(t) {
    const lines = textLines(t.text);
    let h = 28 + 36;
    if (lines) h += lines * 20;
    else if (!t.media.length) h += 20;
    if (t.media.length) h += 176; // mídia em cima, de ponta a ponta
    if (t.quoted) h += 62;
    if (t.links.length) h += 30;
    return { h, lines };
  }

  // ---------- layout ----------
  const sortKey = (t) => (t.order ? Number(t.order) : 0) || t.savedAt || 0;
  // Ordem dentro da categoria. O desempate é sempre o mesmo, para o desenho não mudar de uma vez para outra.
  const saves = (t) => (t.stats && t.stats.bookmarks) || 0;
  const SORTS = {
    recent: () => 0,
    saved: (a, b) => saves(b) - saves(a),
    author: (a, b) => String(a.handle || '').toLowerCase().localeCompare(String(b.handle || '').toLowerCase()),
  };
  // Filtro por tipo, pelo que o post realmente traz.
  const KINDS = [
    ['photo', 'Imagem', (t) => t.media.some((m) => m.type === 'photo')],
    ['video', 'Vídeo', (t) => t.media.some((m) => m.type !== 'photo')],
    ['link', 'Link', (t) => (t.links || []).length > 0 || !!t.card],
  ];
  const usable = () => {
    const wide = innerWidth > 820, left = wide ? 272 : 16, top = wide ? 112 : 176; // trilho à esquerda, barra em cima
    return { left, top, w: Math.max(200, innerWidth - left - 32), h: Math.max(200, innerHeight - top - 72) };
  };

  function computeLayout() {
    const byCat = new Map(state.cats.map((c) => [c.id, []]));
    for (const t of state.tweets) {
      if (!byCat.has(t.category)) t.category = 'outros';
      byCat.get(t.category).push(t);
    }
    const clusters = [];
    state.byId.clear();
    for (const cat of state.cats) {
      const by = SORTS[state.sort] || SORTS.recent;
      const list = byCat.get(cat.id).sort((a, b) => by(a, b) || sortKey(b) - sortKey(a) || (a.id < b.id ? 1 : -1));
      if (!list.length) continue;
      const docked = list.filter((t) => !state.layout.free[t.id]);
      const ms = new Map(list.map((t) => [t.id, measure(t)]));
      const total = docked.reduce((s, t) => s + ms.get(t.id).h + GAP, 0);
      const cols = Math.max(1, Math.min(docked.length || 1, Math.round(Math.sqrt((total * 1.5) / (CARD_W + GAP)))));
      const heights = new Array(cols).fill(HEAD);
      const c = { cat, count: list.length, items: [], x: 0, y: 0, depth: 0, w: 0, h: 0 };
      for (const t of docked) {
        const m = ms.get(t.id);
        let col = 0;
        for (let i = 1; i < cols; i++) if (heights[i] < heights[col]) col = i;
        c.items.push({ t, c, x: col * (CARD_W + GAP), y: heights[col], w: CARD_W, h: m.h, lines: m.lines, free: false, node: null });
        heights[col] += m.h + GAP;
      }
      c.w = cols * CARD_W + (cols - 1) * GAP;
      c.h = Math.max(...heights);
      for (const t of list) {
        const f = state.layout.free[t.id];
        if (f) { const m = ms.get(t.id); c.items.push({ t, c, x: f.x, y: f.y, w: CARD_W, h: m.h, lines: m.lines, free: true, node: null }); }
      }
      for (const it of c.items) state.byId.set(it.t.id, it);
      clusters.push(c);
    }
    // Maior categoria na frente; as outras, cada vez mais fundo.
    const order = [...clusters].sort((a, b) => b.count - a.count);
    order.forEach((c, i) => { c.depth = i * SPACING; });
    // Prateleiras calculadas como a vista inicial as enxerga, para não se cobrirem nela.
    const u = usable();
    let z0 = -12000, hx = 0, hy = 0, s0 = 0.08;
    // Espaço de tela que o título pede (ponto, nome e contagem), para nome comprido de pasta não ser cortado.
    for (const c of order) c.titlePx = u.w < 500 ? u.w / 2 - 12 : Math.min(u.w, Math.max(140, 56 + c.cat.name.length * 9.5)); // tela estreita: duas colunas iguais
    for (let pass = 0; pass < 8 && order.length; pass++) {
      const r = (c) => (F - z0) / (F + c.depth - z0);
      // Largura que a categoria ocupa na prateleira: a dela ou o mínimo para o título caber.
      const vwOf = (c) => Math.max(c.w * r(c), c.titlePx / s0);
      const area = order.reduce((s, c) => s + (vwOf(c) + CLUSTER_GAP) * (c.h * r(c) + CLUSTER_GAP + 44 / s0), 0);
      // Testa algumas larguras de fileira e fica com a que deixa a vista geral maior na tela.
      const widest = Math.max(...order.map(vwOf));
      let best = null;
      for (const k of [0.8, 0.95, 1.05, 1.2, 1.4, 1.65, 1.9, 2.3]) {
        const rowMax = Math.max(Math.sqrt(area * (u.w / u.h)) * k, widest);
        let x = 0, y = 0, rowH = 0, W = 0, inRow = 0, rows = 1;
        const pos = [];
        for (const c of order) {
          const vw = vwOf(c), vh = c.h * r(c);
          if (x > 0 && x + vw > rowMax) { x = 0; y += rowH + CLUSTER_GAP + 44 / s0; rowH = 0; inRow = 0; rows++; }
          pos.push([x, y]); inRow++;
          x += vw + CLUSTER_GAP;
          W = Math.max(W, x - CLUSTER_GAP);
          rowH = Math.max(rowH, vh);
        }
        // Uma categoria sozinha na última fileira perde um pouco na escolha.
        const H = y + rowH, fit = Math.min(u.w / W, u.h / H) * (rows > 1 && inRow === 1 ? 0.94 : 1);
        if (!best || fit > best.fit * 1.001) best = { fit, W, H, pos };
      }
      order.forEach((c, n) => { c.vx = best.pos[n][0]; c.vy = best.pos[n][1]; });
      const W = best.W, H = best.H;
      hx = W / 2; hy = H / 2;
      s0 = Math.min(u.w / W, u.h / H, 1);
      z0 = F - F / s0;
    }
    const offX = (u.left + u.w / 2 - innerWidth / 2) / s0, offY = (u.top + u.h / 2 - innerHeight / 2) / s0;
    for (const c of order) {
      const r = (F - z0) / (F + c.depth - z0);
      // A vista inicial fica deslocada do centro da tela (a legenda ocupa a esquerda). O deslocamento entra
      // aqui para as prateleiras mais fundas não escorregarem em relação às da frente.
      c.x = hx - offX + (c.vx - hx + offX) / r;
      c.y = hy - offY + (c.vy - hy + offY) / r;
      const o = state.layout.clusters[c.cat.id];
      if (o) { c.x = o.x; c.y = o.y; }
    }
    const c0 = { x: innerWidth / 2, y: innerHeight / 2 };
    state.home = { x: hx - (u.left + u.w / 2 - c0.x) / s0, y: hy - (u.top + u.h / 2 - c0.y) / s0, z: z0 };
    state.clusters = order; // da frente para o fundo
  }

  // ---------- construção dos elementos ----------
  const dateFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short' });
  const dateFmtY = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit' });
  const thisYear = new Date().getFullYear();
  function shortDate(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '';
    return (d.getFullYear() === thisYear ? dateFmt : dateFmtY).format(d).replace('.', '');
  }
  function thumb(u) {
    try {
      const url = new URL(u);
      if (url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/') && !url.search) return u + '?name=small';
    } catch (e) {}
    return u;
  }
  // Miniatura de 240 px (uns 8 KB): é a que o mosaico da vista distante usa.
  function tiny(u) {
    try {
      const url = new URL(u);
      if (url.hostname !== 'pbs.twimg.com') return u;
      const m = /^(.*)\.(jpe?g|png|webp)$/i.exec(url.pathname);
      const fmt = (m ? m[2] : url.searchParams.get('format') || 'jpg').toLowerCase().replace('jpeg', 'jpg');
      return url.origin + (m ? m[1] : url.pathname) + '?format=' + fmt + '&name=240x240';
    } catch (e) { return u; }
  }
  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }

  function buildCard(it) {
    const t = it.t;
    const card = el('article', 'card' + (it.free ? ' free' : ''));
    card.dataset.id = t.id;
    card.style.height = it.h + 'px';
    card.style.transform = 'translate(' + it.x + 'px,' + it.y + 'px)';
    const who = el('div', 'who');
    let av;
    if (t.avatar) {
      av = el('img', 'av');
      av.src = px(t.avatar); av.alt = ''; av.loading = 'lazy'; av.decoding = 'async'; av.draggable = false;
    } else {
      av = el('span', 'av', (t.name || t.handle || '?').trim().charAt(0).toUpperCase());
    }
    const names = el('div', 'names');
    names.append(el('b', '', t.name || t.handle || 'Post salvo'), el('span', '', t.handle ? '@' + t.handle : ''));
    who.append(av, names, el('time', '', shortDate(t.createdAt)));
    card.append(who);
    if (it.lines) {
      const p = el('p', '', t.text);
      p.style.webkitLineClamp = String(it.lines);
      p.style.height = it.lines * 20 + 'px';
      card.append(p);
    } else if (!t.media.length) {
      card.append(el('p', 'pending', 'Conteúdo ainda não lido. Abra seus salvos no X para completar.'));
    }
    if (t.media.length) {
      const m = el('div', 'media');
      const img = el('img');
      img.src = px(thumb(t.media[0].thumb)); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.draggable = false;
      m.append(img);
      const label = t.media[0].type === 'video' ? 'Vídeo' : t.media.length > 1 ? t.media.length + ' imagens' : '';
      if (label) m.append(el('span', 'tag', label));
      card.prepend(m);
    }
    if (t.quoted) card.append(el('div', 'quote', (t.quoted.handle ? '@' + t.quoted.handle + ': ' : '') + t.quoted.text));
    if (t.links.length) card.append(el('div', 'link', host(t.links[0]) + (t.links.length > 1 ? ' e mais ' + (t.links.length - 1) : '')));
    if (state.filtering && !t._hit) card.classList.add('dim');
    if (readerIt && readerIt.t.id === t.id) card.classList.add('open');
    return card;
  }

  function buildPlane(c) {
    const plane = el('section', 'plane');
    plane.dataset.cat = c.cat.id;
    plane.style.setProperty('--c', c.cat.color);
    const head = el('div', 'cluster-head');
    const dot = el('i');
    head.append(dot, el('h2', '', c.cat.name), el('span', '', String(c.count)));
    const far = el('canvas', 'far');
    // Teto de 1600 px no lado maior: categoria gigante não vira bitmap gigante.
    c.q = Math.min(LOD_Q, 1600 / Math.max(c.w, c.h));
    far.width = Math.max(1, Math.round(c.w * c.q));
    far.height = Math.max(1, Math.round(c.h * c.q));
    far.style.width = c.w + 'px';
    far.style.height = c.h + 'px';
    const cards = el('div', 'cards');
    plane.append(far, cards, head);
    c.plane = plane; c.head = head; c.far = far; c.cards = cards;
    c.shown = true; c.lod = null; c.op = -1; c.hs = -1; c.farDirty = true; c.farAt = 0; c.tf = '';
    return plane;
  }

  // Vista distante: um desenho único por plano, com a miniatura real de cada post.
  // As miniaturas entram aos poucos (poucas por vez) e cada uma pinta só o seu retângulo.
  const tiles = new Map(); // url -> { img, ok, waiting: [fn] }
  const tileQueue = [];
  let tileActive = 0;
  const TILE_PARALLEL = 8;
  function pumpTiles() {
    while (tileActive < TILE_PARALLEL && tileQueue.length) {
      const tile = tileQueue.shift();
      tileActive++;
      const done = (ok) => {
        tileActive--;
        tile.ok = ok;
        const w = tile.waiting; tile.waiting = null;
        if (ok) for (const fn of w) fn();
        pumpTiles();
      };
      tile.img.onload = () => (tile.img.decode ? tile.img.decode().then(() => done(true), () => done(true)) : done(true));
      tile.img.onerror = () => done(false);
      tile.img.src = px(tile.url);
    }
  }
  function tileFor(url, onReady) {
    let tile = tiles.get(url);
    if (!tile) {
      tile = { url, img: new Image(), ok: null, waiting: [] };
      tile.img.decoding = 'async';
      tiles.set(url, tile);
      tileQueue.push(tile);
      pumpTiles();
    }
    if (tile.ok) return tile.img;
    if (tile.waiting) tile.waiting.push(onReady);
    return null;
  }
  const farTheme = () => {
    const css = getComputedStyle(document.documentElement);
    return { surface: css.getPropertyValue('--surface').trim() || '#161618', well: css.getPropertyValue('--surface-2').trim() || '#1d1d20',
      ink: css.getPropertyValue('--faint').trim() || '#6c6c74' };
  };
  function paintFarItem(c, it, g, th) {
    const q = c.q, t = it.t;
    const x = it.x * q, y = it.y * q, w = it.w * q, h = it.h * q;
    g.clearRect(x, y, w, h);
    g.globalAlpha = state.filtering && !t._hit ? 0.1 : 1;
    g.fillStyle = th.surface;
    g.fillRect(x, y, w, h);
    const base = g.globalAlpha;
    // Texto vira barras finas: dá a textura de post sem custar nada.
    g.fillStyle = th.ink;
    g.globalAlpha = base * 0.35;
    const ty = t.media.length ? 232 : 56;
    for (let i = 0; i < it.lines; i++) g.fillRect(x + 14 * q, y + (ty + i * 20) * q, (i === it.lines - 1 ? 150 : 252) * q, 8 * q);
    g.globalAlpha = base;
    if (t.media.length) {
      const mx = x, my = y, mw = w, mh = 176 * q;
      const img = tileFor(tiny(t.media[0].thumb), () => {
        if (!c.plane.isConnected) return;
        // Plano em vista distante e já pintado (ou no meio das fatias): pinta só este card. Senão, a próxima pintura pega.
        if (c.lod && !(c.farDirty && c.farAt === 0)) paintFarItem(c, it, c.far.getContext('2d'), farTheme());
        else if (!c.lod) { c.farDirty = true; c.farAt = 0; }
      });
      if (img && img.naturalWidth) {
        const r = Math.max(mw / img.naturalWidth, mh / img.naturalHeight);
        const sw = mw / r, sh = mh / r;
        g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, mx, my, mw, mh);
      } else {
        g.fillStyle = th.well;
        g.fillRect(mx, my, mw, mh);
      }
    }
    g.globalAlpha = 1;
  }
  // Pinta em fatias (FAR_SLICE cards por frame) para a troca de nível de detalhe não custar um frame longo.
  const FAR_SLICE = 90;
  function paintFar(c) {
    const g = c.far.getContext('2d');
    if (c.farAt === 0) g.clearRect(0, 0, c.far.width, c.far.height);
    const th = farTheme();
    const end = Math.min(c.items.length, c.farAt + FAR_SLICE);
    for (let i = c.farAt; i < end; i++) paintFarItem(c, c.items[i], g, th);
    c.farAt = end;
    if (end >= c.items.length) { c.farDirty = false; c.farAt = 0; return true; }
    return false;
  }

  // ---------- projeção ----------
  const scaleOf = (c, z) => {
    const den = F + c.depth - z;
    return den > 1 ? F / den : Infinity;
  };
  const visibleScale = (s) => s > 0 && s <= S_HIDE;
  // Plano que serve de referência para medir arrasto e zoom: o mais próximo ainda visível.
  function onScreen(c, x, y, z, pad) {
    const s = scaleOf(c, z);
    if (!visibleScale(s)) return false;
    const sx = innerWidth / 2 + (c.x - x) * s, sy = innerHeight / 2 + (c.y - y) * s;
    return sx < innerWidth + pad && sy < innerHeight + pad && sx + c.w * s > -pad && sy + c.h * s > -pad - 80;
  }
  function focusCluster(z, x = tgt.x, y = tgt.y) {
    for (const c of state.clusters) if (onScreen(c, x, y, z, 0)) return c;
    for (const c of state.clusters) if (visibleScale(scaleOf(c, z))) return c;
    return state.clusters[state.clusters.length - 1] || null;
  }
  // Qual categoria está sob o ponteiro (da frente para o fundo).
  function pick(px, py, margin) {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    for (const c of state.clusters) {
      const s = scaleOf(c, cam.z);
      if (!visibleScale(s)) continue;
      const lx = (px - cx) / s + cam.x - c.x, ly = (py - cy) / s + cam.y - c.y;
      if (lx >= -margin && lx <= c.w + margin && ly >= -margin && ly <= c.h + margin) return { c, lx, ly, s };
    }
    return null;
  }

  // ---------- render ----------
  let raf = 0, lastT = 0, pending = false;
  const drag = { mode: '', node: null, it: null, c: null, sx: 0, sy: 0, ox: 0, oy: 0, s: 1, moved: false, vx: 0, vy: 0, lt: 0 };

  function schedule() { if (!raf) raf = requestAnimationFrame(frame); }

  function frame(now) {
    raf = 0;
    const dt = Math.min(64, lastT ? now - lastT : 16);
    lastT = now;
    const a = reduceMotion ? 1 : 1 - Math.exp(-dt / 85);
    let moving = false;
    for (const k of ['x', 'y', 'z', 'rx', 'ry']) {
      const d = tgt[k] - cam[k];
      if (Math.abs(d) < (k === 'rx' || k === 'ry' ? 0.02 : 0.05)) cam[k] = tgt[k];
      else { cam[k] += d * a; moving = true; }
    }
    render();
    if (moving || pending) schedule();
    else { lastT = 0; saveCam(); }
  }

  function render() {
    pending = false;
    let budget = MOUNT_BUDGET;
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const tilt = Math.abs(cam.rx) + Math.abs(cam.ry);
    const pad = 260 + tilt * 30;
    const tf = tilt ? 'rotateX(' + cam.rx.toFixed(2) + 'deg) rotateY(' + cam.ry.toFixed(2) + 'deg)' : '';
    if (tf !== scene._tf) { scene.style.transform = tf; scene._tf = tf; }

    let nearest = 0;
    for (const c of state.clusters) if (onScreen(c, cam.x, cam.y, cam.z, 0)) { nearest = scaleOf(c, cam.z); break; }

    for (const c of state.clusters) {
      const s = scaleOf(c, cam.z);
      const sx = cx + (c.x - cam.x) * s, sy = cy + (c.y - cam.y) * s;
      const on = onScreen(c, cam.x, cam.y, cam.z, pad);
      if (!on) {
        if (c.shown) { c.plane.style.display = 'none'; c.shown = false; unmountAll(c); }
        continue;
      }
      if (!c.shown) { c.plane.style.display = ''; c.shown = true; }
      const t = 'translate3d(' + (c.x - cam.x).toFixed(1) + 'px,' + (c.y - cam.y).toFixed(1) + 'px,' + (cam.z - c.depth).toFixed(1) + 'px)';
      if (t !== c.tf) { c.plane.style.transform = t; c.tf = t; }

      // Some ao passar pela câmera; esmaece quanto mais fundo em relação ao plano da frente.
      let op = s > S_FADE ? 1 - (s - S_FADE) / (S_HIDE - S_FADE) : Math.max(0.62, Math.min(1, nearest ? Math.pow(s / nearest, 1.4) : 1));
      op = Math.round(op * 50) / 50;
      if (op !== c.op) {
        c.plane.style.opacity = op;
        c.plane.style.pointerEvents = s > S_FADE && op < 0.6 ? 'none' : '';
        c.op = op;
      }
      const hs = Math.round(Math.max(1, (innerWidth < 520 ? 0.48 : 0.62) / s) * 20) / 20; // tela estreita: título menor, em até duas linhas
      if (hs !== c.hs) {
        c.head.style.transform = 'scale(' + hs + ')';
        c.head.style.maxWidth = Math.max((c.titlePx || 150) / (hs * s), (c.w + CLUSTER_GAP * 0.5) / hs) + 'px';
        c.hs = hs;
      }
      const lod = s < S_LOD;
      if (lod !== c.lod) {
        c.lod = lod;
        c.plane.classList.toggle('is-far', lod);
        if (lod) unmountAll(c);
      }
      if (lod) { if (c.farDirty && !paintFar(c)) pending = true; continue; }

      // Corte por vista, nas coordenadas do próprio plano. Monta perto, desmonta só bem longe.
      const x0 = (-pad - sx) / s, y0 = (-pad - sy) / s, x1 = (innerWidth + pad - sx) / s, y1 = (innerHeight + pad - sy) / s;
      const far = 600 / s;
      for (const it of c.items) {
        const inside = it.x < x1 && it.y < y1 && it.x + it.w > x0 && it.y + it.h > y0;
        if (it.node) {
          if (!inside && it.node !== drag.node && (it.x > x1 + far || it.y > y1 + far || it.x + it.w < x0 - far || it.y + it.h < y0 - far)) {
            it.node.remove(); it.node = null; stats.mounted--;
          }
        } else if (inside) {
          if (budget <= 0) { pending = true; continue; }
          budget--;
          it.node = buildCard(it);
          c.cards.append(it.node);
          stats.mounted++;
          if (stats.mounted > stats.peak) stats.peak = stats.mounted;
        }
      }
    }
    const f = focusCluster(cam.z, cam.x, cam.y);
    const pct = f ? Math.round(scaleOf(f, cam.z) * 100) + '%' : '';
    if (pct !== zpct._v) { zpct.textContent = pct; zpct._v = pct; }
    // Na vista geral nenhuma categoria está "em foco"; a legenda só marca quando há uma de perto.
    const cur = f && scaleOf(f, cam.z) >= S_LOD ? f.cat.id : '';
    if (cur !== legendCur) {
      legendCur = cur;
      for (const b of $('#legend').children) b.toggleAttribute('aria-current', b.dataset.cat === cur);
      // Andar com a câmera só corrige o endereço; não cria passo no histórico.
      if (reader.hidden) setRoute(cur ? { c: cur } : {}, false);
      paintWhere();
    }
  }
  let legendCur = '';

  function unmountAll(c) {
    for (const it of c.items) if (it.node && it.node !== drag.node) { it.node.remove(); it.node = null; stats.mounted--; }
  }

  function rebuild() {
    computeLayout();
    scene.textContent = '';
    stats.mounted = 0;
    for (const c of state.clusters) scene.append(buildPlane(c));
    paintLegend();
    publishPositions();
    const n = state.tweets.length;
    $('#total').textContent = n ? n + (n === 1 ? ' post' : ' posts') : '';
    $('#empty').hidden = n > 0;
    $('#legend').hidden = $('#zoom').hidden = n === 0;
    applyQuery();
    paintKinds();
    paintWhere();
    schedule();
  }

  function paintLegend() {
    const nav = $('#legend');
    nav.textContent = '';
    legendCur = '';
    for (const c of state.clusters) {
      const b = el('button');
      b.dataset.cat = c.cat.id;
      const dot = el('i');
      dot.style.background = c.cat.color;
      const n = nav.children.length + 1;
      b.append(dot, el('b', '', c.cat.name));
      if (n <= 9) b.title = 'Tecla ' + n;
      b.append(el('span', '', String(c.count)));
      b.addEventListener('click', () => goCluster(c));
      nav.append(b);
    }
  }

  // ---------- rota ----------
  // O endereço (#c=categoria, #p=post) é só o estado escrito por extenso: dá link copiável e faz o voltar funcionar.
  // Passo novo no histórico só em ação explícita (escolher categoria, abrir post).
  const routeOf = () => { const m = /^#(c|p)=(.+)$/.exec(location.hash); return m ? { [m[1]]: decodeURIComponent(m[2]) } : {}; };
  const depth = () => (history.state && history.state.d) || 0;
  function setRoute(r, push) {
    const h = r.p ? '#p=' + encodeURIComponent(r.p) : r.c ? '#c=' + encodeURIComponent(r.c) : '';
    if (h === location.hash) return;
    const url = location.pathname + location.search + h;
    if (push) history.pushState({ d: depth() + 1 }, '', url); else history.replaceState({ d: depth() }, '', url);
  }
  function applyRoute() {
    const r = routeOf();
    const it = r.p ? state.byId.get(r.p) : null;
    if (it) { showReader(it.t); flyToItem(it); }
    else if (!reader.hidden) hideReader(); // fechar o post deixa a câmera onde está
    else {
      const c = r.c && state.clusters.find((x) => x.cat.id === r.c);
      if (c) flyToCluster(c); else flyHome();
    }
    paintWhere();
  }
  addEventListener('popstate', applyRoute);
  function goCluster(c) {
    setRoute({ c: c.cat.id }, true);
    flyToCluster(c);
  }
  function goBack() {
    if (depth() > 0) history.back();
    else if (!reader.hidden) closeReader();
    else { setRoute({}, false); flyHome(); }
  }
  // Onde estou: categoria de perto (ou a do post aberto), senão o acervo inteiro.
  function paintWhere() {
    const c = readerIt ? readerIt.c : state.clusters.find((x) => x.cat.id === legendCur);
    $('#where').textContent = c ? c.cat.name : 'Todos os salvos';
    $('#wcount').textContent = String(c ? c.count : state.tweets.length || '');
    $('#back').hidden = !c;
  }

  // ---------- câmera ----------
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const zpct = $('#zpct');
  let saveTimer = 0;
  function saveCam() {
    clearTimeout(saveTimer);
    if (!state.tweets.length || params.has('qa')) return; // ?qa: conferência visual não mexe na câmera salva
    saveTimer = setTimeout(() => DB.setMeta('cam', { x: tgt.x, y: tgt.y, z: tgt.z, rx: tgt.rx, ry: tgt.ry }), 500);
  }
  function zLimits() {
    const last = state.clusters[state.clusters.length - 1];
    return { min: Math.min(state.home.z * 1.6, -400), max: last ? F + last.depth - F / 1.4 : 0 };
  }
  const clampZ = (z) => { const l = zLimits(); return Math.min(l.max, Math.max(l.min, z)); };

  // Aproxima ou afasta mantendo fixo o ponto sob o cursor no plano de referência.
  function dolly(px, py, factor) {
    const hit = pick(px, py, 60);
    const c = hit ? hit.c : focusCluster(tgt.z);
    if (!c) return;
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const s = scaleOf(c, tgt.z);
    if (!visibleScale(s)) return;
    const ns = Math.min(S_FADE, Math.max(0.01, s * factor));
    const nz = clampZ(F + c.depth - F / ns);
    const s2 = scaleOf(c, nz);
    const wx = tgt.x + (px - cx) / s, wy = tgt.y + (py - cy) / s;
    tgt.x = wx - (px - cx) / s2;
    tgt.y = wy - (py - cy) / s2;
    tgt.z = nz;
    schedule();
  }
  // Quando o plano da frente já está no limite, o próximo gesto atravessa para a camada seguinte.
  function dive() {
    const f = focusCluster(tgt.z);
    const next = f && state.clusters[state.clusters.indexOf(f) + 1];
    if (next) { tgt.z = clampZ(F + next.depth - F / 0.9); schedule(); }
  }
  function flyToCluster(c) {
    const u = usable();
    const s = Math.min(u.w / c.w, u.h / Math.min(c.h, 1500), 1);
    const cx = innerWidth / 2, cy = innerHeight / 2;
    tgt.z = F + c.depth - F / s;
    tgt.x = c.x + c.w / 2 - (u.left + u.w / 2 - cx) / s;
    tgt.y = c.y - (u.top + Math.max(0, (u.h - c.h * s) / 2) - cy) / s;
    schedule();
  }
  // Leva a câmera até um card, deixando-o no meio da área livre (ao lado do leitor, se aberto).
  function flyToItem(it) {
    const c = it.c, s = 0.9;
    const u = usable();
    const right = !reader.hidden && innerWidth > 900 ? 552 : 16;
    const px = u.left + (innerWidth - u.left - right) / 2, py = u.top + (innerHeight - u.top - 72) / 2;
    tgt.z = F + c.depth - F / s;
    tgt.x = c.x + it.x + it.w / 2 - (px - innerWidth / 2) / s;
    tgt.y = c.y + it.y + Math.min(it.h, 520) / 2 - (py - innerHeight / 2) / s;
    tgt.rx = tgt.ry = 0;
    schedule();
  }
  function flyHome() {
    Object.assign(tgt, state.home, { rx: 0, ry: 0 });
    schedule();
  }

  let lastDive = 0;
  stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const mouseWheel = ev.deltaX === 0 && Number.isInteger(ev.deltaY) && Math.abs(ev.deltaY) >= 50;
    if (ev.ctrlKey || ev.metaKey || mouseWheel) {
      const step = ev.ctrlKey && !mouseWheel ? ev.deltaY * 0.01 : ev.deltaY * 0.0016;
      const f = focusCluster(tgt.z);
      if (step < 0 && f && scaleOf(f, tgt.z) >= S_FADE - 0.01) {
        if (ev.timeStamp - lastDive > 450) { lastDive = ev.timeStamp; dive(); }
      } else dolly(ev.clientX, ev.clientY, Math.exp(-step));
    } else {
      const f = focusCluster(tgt.z);
      const s = f ? scaleOf(f, tgt.z) : 1;
      tgt.x += ev.deltaX / s;
      tgt.y += ev.deltaY / s;
      schedule();
    }
  }, { passive: false });

  // ---------- ponteiro: mover câmera, inclinar, arrastar card ou categoria ----------
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button === 2) return;
    hideMenu();
    if (!reader.hidden && !ev.target.closest('.card')) closeReader();
    const card = ev.button === 0 && !ev.shiftKey ? ev.target.closest('.card') : null;
    const head = ev.button === 0 && !ev.shiftKey ? ev.target.closest('.cluster-head') : null;
    drag.sx = ev.clientX; drag.sy = ev.clientY; drag.moved = false; drag.vx = drag.vy = 0; drag.lt = performance.now();
    if (card) {
      const it = state.byId.get(card.dataset.id);
      drag.mode = 'card'; drag.node = card; drag.it = it; drag.c = it.c;
      drag.ox = it.x; drag.oy = it.y; drag.s = scaleOf(it.c, cam.z);
    } else if (head) {
      const c = state.clusters.find((k) => k.head === head);
      drag.mode = 'cluster'; drag.c = c; drag.ox = c.x; drag.oy = c.y; drag.s = scaleOf(c, cam.z);
    } else if (ev.shiftKey || ev.button === 1) {
      drag.mode = 'tilt'; drag.ox = tgt.ry; drag.oy = tgt.rx;
      ev.preventDefault();
    } else {
      const f = focusCluster(cam.z, cam.x, cam.y);
      drag.mode = 'pan'; drag.ox = cam.x; drag.oy = cam.y; drag.s = f ? scaleOf(f, cam.z) : 1;
      tgt.x = cam.x; tgt.y = cam.y; tgt.z = cam.z;
      stage.classList.add('panning');
    }
    stage.setPointerCapture(ev.pointerId);
  });

  stage.addEventListener('pointermove', (ev) => {
    if (!drag.mode) return;
    const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    if (drag.mode === 'pan') {
      const now = performance.now(), dt = Math.max(1, now - drag.lt);
      const nx = drag.ox - dx / drag.s, ny = drag.oy - dy / drag.s;
      drag.vx = 0.6 * drag.vx + 0.4 * ((nx - tgt.x) / dt);
      drag.vy = 0.6 * drag.vy + 0.4 * ((ny - tgt.y) / dt);
      drag.lt = now;
      tgt.x = cam.x = nx; tgt.y = cam.y = ny;
      schedule();
    } else if (drag.mode === 'tilt') {
      tgt.ry = Math.max(-TILT_MAX, Math.min(TILT_MAX, drag.ox + dx * 0.12));
      tgt.rx = Math.max(-TILT_MAX, Math.min(TILT_MAX, drag.oy - dy * 0.12));
      schedule();
    } else if (drag.mode === 'card') {
      drag.node.classList.add('dragging');
      drag.node.style.transform = 'translate(' + (drag.ox + dx / drag.s) + 'px,' + (drag.oy + dy / drag.s) + 'px)';
      const over = pick(ev.clientX, ev.clientY, 40);
      for (const c of state.clusters) c.head.classList.toggle('target', !!over && over.c === c && c !== drag.c);
    } else if (drag.mode === 'cluster') {
      drag.c.x = drag.ox + dx / drag.s;
      drag.c.y = drag.oy + dy / drag.s;
      schedule();
    }
  });

  async function endDrag(ev) {
    if (!drag.mode) return;
    const mode = drag.mode, moved = drag.moved;
    drag.mode = '';
    stage.classList.remove('panning');
    for (const c of state.clusters) c.head.classList.remove('target');
    if (mode === 'pan' && moved && performance.now() - drag.lt < 60) {
      // Inércia: a câmera segue um pouco na direção do gesto.
      tgt.x += drag.vx * 180; tgt.y += drag.vy * 180;
      schedule();
    } else if (mode === 'pan' || mode === 'tilt') {
      saveCam();
    } else if (mode === 'card') {
      const node = drag.node, it = drag.it;
      drag.node = null;
      node.classList.remove('dragging');
      if (!moved) {
        if (ev.type === 'pointerup') openReader(it.t);
        return;
      }
      const over = pick(ev.clientX, ev.clientY, 40);
      if (over) {
        delete state.layout.free[it.t.id];
        if (over.c !== it.c) await setCategory(it.t, over.c.cat.id);
      } else {
        state.layout.free[it.t.id] = {
          x: Math.round(drag.ox + (ev.clientX - drag.sx) / drag.s),
          y: Math.round(drag.oy + (ev.clientY - drag.sy) / drag.s),
        };
      }
      await DB.setMeta('layout', state.layout);
      rebuild();
    } else if (mode === 'cluster' && moved) {
      state.layout.clusters[drag.c.cat.id] = { x: Math.round(drag.c.x), y: Math.round(drag.c.y) };
      await DB.setMeta('layout', state.layout);
      publishPositions();
    }
  }
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('auxclick', (ev) => { if (ev.button === 1) ev.preventDefault(); });

  async function setCategory(t, catId) {
    t.category = catId;
    t.categoryManual = true;
    await DB.patch(t.id, { category: catId, categoryManual: true });
  }

  // Posição de cada card vai para o arquivo que os agentes leem.
  let posTimer = 0;
  function publishPositions() {
    if (!inExtension || params.has('qa')) return;
    clearTimeout(posTimer);
    posTimer = setTimeout(async () => {
      const pos = {};
      for (const c of state.clusters) for (const it of c.items) {
        if (!it.t._synthetic) pos[it.t.id] = { x: Math.round(c.x + it.x), y: Math.round(c.y + it.y), z: -c.depth, free: it.free };
      }
      await DB.setMeta('positions', pos);
      Ext.send({ type: 'xsc:exportSoon' }).catch(() => {});
    }, 600);
  }

  // ---------- leitor: o post inteiro, sem sair do canvas ----------
  const reader = $('#reader');
  const fullDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'short' });
  const safeHttp = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch (e) { return ''; } };
  function large(u) {
    try {
      const url = new URL(u);
      if (url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/') && !url.search) return u + '?name=large';
    } catch (e) {}
    return u;
  }
  function link(href, text, cls) {
    const a = el('a', cls, text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }
  // Texto do post com menções, hashtags e links clicáveis, como no X. Nunca innerHTML.
  function richText(text, links, cls) {
    const p = el('p', cls || 'r-text');
    const norm = (u) => u.replace(/^https?:\/\/(www\.)?/, '');
    const full = (links || []).map((u) => ({ href: safeHttp(u), key: norm(u) })).filter((x) => x.href);
    const rx = /(https?:\/\/[^\s]+|(?<![\p{L}\p{N}_@])@[A-Za-z0-9_]{1,15}|(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+|(?<![\p{L}\p{N}@/.])[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s…]*)?…?)/giu;
    let at = 0;
    for (const m of text.matchAll(rx)) {
      const tok = m[0];
      let href = '';
      if (/^https?:/i.test(tok)) href = safeHttp(tok);
      else if (tok[0] === '@') href = 'https://x.com/' + tok.slice(1);
      else if (tok[0] === '#') href = 'https://x.com/hashtag/' + encodeURIComponent(tok.slice(1));
      else { const k = tok.replace(/…$/, '').replace(/^www\./, ''); const hit = k.length > 3 && full.find((x) => x.key.startsWith(k)); href = hit ? hit.href : ''; }
      if (!href) continue;
      if (m.index > at) p.append(text.slice(at, m.index));
      p.append(link(href, /^https?:/i.test(tok) ? norm(tok).slice(0, 60) : tok));
      at = m.index + tok.length;
    }
    if (at < text.length) p.append(text.slice(at));
    return p;
  }
  // Embed oficial, um por vez: só para post importado (texto cortado) ou vídeo sem arquivo direto.
  function embed(t, slot) {
    const f = el('iframe', 'r-embed');
    f.src = 'https://platform.twitter.com/embed/Tweet.html?dnt=true&theme=' + (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') + '&id=' + encodeURIComponent(t.id);
    f.title = 'Post no X';
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
    f.loading = 'lazy';
    reader.querySelectorAll('.r-embed').forEach((n) => n.remove());
    slot.replaceChildren(f);
  }
  let readerIt = null;
  // Com busca ativa e o post entre os resultados, anterior/próximo andam pelos resultados; senão, pela categoria.
  function neighbors(it) {
    if (state.filtering && it.t._hit) {
      const hits = [];
      for (const c of state.clusters) for (const x of c.items) if (x.t._hit) hits.push(x);
      return { list: hits, label: state.query ? 'na busca' : 'no filtro' };
    }
    return { list: it.c.items.filter((x) => !x.free || x === it), label: 'em ' + it.c.cat.name };
  }
  function stepReader(d) {
    if (!readerIt) return;
    const { list } = neighbors(readerIt);
    const next = list[list.indexOf(readerIt) + d];
    if (next) { openReader(next.t); flyToItem(next); }
  }
  function markOpen(id) {
    for (const n of scene.querySelectorAll('.card.open')) n.classList.remove('open');
    const it = id && state.byId.get(id);
    if (it && it.node) it.node.classList.add('open');
  }
  const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
  const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });
  const NS = 'http://www.w3.org/2000/svg';
  const ICON = {
    reply: 'M4 5h16v11h-9l-5 4v-4H4z',
    repost: 'M4 9l3-3 3 3M7 6v9a2 2 0 0 0 2 2h4M20 15l-3 3-3-3M17 18V9a2 2 0 0 0-2-2h-4',
    like: 'M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z',
    save: 'M7 4h10v16l-5-4-5 4z',
    views: 'M5 20v-8M12 20V4M19 20v-11',
    play: 'M8 5v14l11-7z',
  };
  function icon(name, cls) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', ICON[name]);
    s.append(p);
    return s;
  }
  function verifiedBadge() {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'r-ver'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'Conta verificada');
    const a = document.createElementNS(NS, 'circle'); a.setAttribute('cx', '12'); a.setAttribute('cy', '12'); a.setAttribute('r', '10');
    const b = document.createElementNS(NS, 'path'); b.setAttribute('d', 'M7.5 12.5l3 3 6-7');
    s.append(a, b);
    return s;
  }
  function avatar(u, name, cls) {
    return u ? Object.assign(el('img', cls), { src: px(u), alt: '' }) : el('span', cls, (name || '?').trim().charAt(0).toUpperCase());
  }
  // Mídia na grade do X: 1 inteira, 2 lado a lado, 3 com a primeira alta, 4 em 2 por 2.
  function mediaGrid(t, media, embedSlot, quoted) {
    const list = media.slice(0, 4);
    const grid = el('div', 'r-grid');
    grid.dataset.n = String(list.length);
    for (const m of list) {
      if (m.type === 'photo') {
        const a = link(safeHttp(m.thumb), '', 'r-cell');
        const img = el('img');
        img.src = px(quoted ? m.thumb : large(m.thumb)); img.alt = m.alt || ''; img.decoding = 'async';
        if (list.length === 1 && m.w && m.h) img.style.aspectRatio = m.w + ' / ' + m.h;
        a.append(img);
        grid.append(a);
      } else if (m.video && !quoted) {
        const v = el('video', 'r-cell');
        v.controls = true; v.preload = 'metadata'; v.playsInline = true; v.poster = px(m.thumb); v.src = m.video;
        if (list.length === 1 && m.w && m.h) v.style.aspectRatio = m.w + ' / ' + m.h;
        if (m.type === 'gif') { v.loop = true; v.muted = true; v.autoplay = true; }
        v.addEventListener('error', () => { grid.remove(); embed(t, embedSlot); }, { once: true });
        grid.append(v);
      } else {
        const box = el('div', 'r-cell r-poster');
        const img = el('img');
        img.src = px(m.thumb); img.alt = '';
        box.append(img);
        if (quoted) box.append(icon('play', 'r-play'));
        else {
          const play = el('button', '', 'Carregar vídeo');
          play.addEventListener('click', () => { grid.remove(); embed(t, embedSlot); });
          box.append(play);
        }
        grid.append(box);
      }
    }
    return grid;
  }
  function dateLine(iso) {
    const d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? timeFmt.format(d) + ' · ' + dayFmt.format(d) : '';
  }
  function openReader(t) {
    const push = reader.hidden; // abrir cria um passo; passar de um post a outro só troca o endereço
    showReader(t);
    setRoute({ p: t.id }, push);
    paintWhere();
  }
  function showReader(t) {
    hideMenu();
    reader.textContent = '';
    readerIt = state.byId.get(t.id) || null;
    // barra do leitor: onde estou e fechar (isto é do Kipa, não do post)
    const bar = el('div', 'r-bar');
    if (readerIt) {
      const { list, label } = neighbors(readerIt), i = list.indexOf(readerIt);
      const prev = el('button', 'r-step', '‹'), next = el('button', 'r-step', '›');
      prev.setAttribute('aria-label', 'Post anterior'); next.setAttribute('aria-label', 'Próximo post');
      prev.disabled = i <= 0; next.disabled = i >= list.length - 1;
      prev.addEventListener('click', () => stepReader(-1));
      next.addEventListener('click', () => stepReader(1));
      bar.append(prev, next, el('span', 'r-pos', (i + 1) + ' de ' + list.length + ' ' + label));
    } else bar.append(el('span', 'r-pos', ''));
    const close = el('button', 'r-close', '×');
    close.setAttribute('aria-label', 'Fechar');
    close.addEventListener('click', closeReader);
    bar.append(close);

    // o post, na ordem em que o X mostra
    const body = el('article', 'r-body');
    const head = el('header', 'r-head');
    const names = el('div', 'names');
    const nm = el('b', '', t.name || t.handle || 'Post salvo');
    if (t.verified) nm.append(verifiedBadge());
    names.append(nm, el('span', '', t.handle ? '@' + t.handle : ''));
    const who = t.handle ? link('https://x.com/' + encodeURIComponent(t.handle), '', 'r-who') : el('div', 'r-who');
    who.append(avatar(t.avatar, t.name || t.handle, 'av'), names);
    head.append(who);
    body.append(head);
    if (t.replyTo) { const r = el('p', 'r-reply', 'Em resposta a '); r.append(link('https://x.com/' + encodeURIComponent(t.replyTo), '@' + t.replyTo)); body.append(r); }
    if (t.text) body.append(richText(t.text, t.links));
    const embedSlot = el('div', 'r-slot');
    if (t.media.length) body.append(mediaGrid(t, t.media, embedSlot, false));
    if (t.card && !t.media.length) {
      const href = safeHttp(t.card.url) || safeHttp(t.links[0] || '');
      const card = href ? link(href, '', 'r-card') : el('div', 'r-card');
      if (t.card.image && safeHttp(t.card.image)) {
        // prévia grande: título sobre a imagem e o domínio numa linha embaixo
        const pic = el('div', 'r-card-pic');
        const img = el('img'); img.src = px(t.card.image); img.alt = ''; img.loading = 'lazy';
        pic.append(img, el('b', '', t.card.title));
        card.append(pic);
        if (t.card.domain) card.append(el('small', 'r-card-from', 'De ' + t.card.domain));
      } else {
        const tx = el('div', 'r-card-text');
        tx.append(el('small', '', t.card.domain || ''), el('b', '', t.card.title), el('span', '', t.card.description || ''));
        card.append(tx);
      }
      body.append(card);
    }
    if (t.quoted) {
      const q0 = t.quoted;
      const href = q0.id ? 'https://x.com/' + encodeURIComponent(q0.handle || 'i') + '/status/' + q0.id : '';
      const qd = el('div', 'r-quote');
      const qh = el('div', 'r-quote-head');
      const qn = el('b', '', q0.name || q0.handle || 'Post citado');
      if (q0.verified) qn.append(verifiedBadge());
      qh.append(avatar(q0.avatar, q0.name || q0.handle, 'av'), qn, el('span', '', (q0.handle ? '@' + q0.handle : '') + (q0.createdAt ? ' · ' + dayFmt.format(new Date(q0.createdAt)) : '')));
      qd.append(qh);
      if (q0.text) qd.append(richText(q0.text, [], 'r-quote-text'));
      if (href) qd.append(link(href, 'Abrir o post citado', 'r-quote-open'));
      if (q0.media && q0.media.length) qd.append(mediaGrid(t, q0.media, embedSlot, true));
      body.append(qd);
    }
    body.append(embedSlot);
    if (t.partial) {
      const note = el('div', 'r-note');
      const b = el('button', '', 'Carregar o post completo');
      b.addEventListener('click', () => { note.remove(); embed(t, embedSlot); });
      note.append(el('span', '', 'Importado de arquivo: o texto pode estar cortado até a próxima sincronização.'), b);
      body.append(note);
    }
    const meta = el('p', 'r-meta');
    const when = dateLine(t.createdAt);
    if (when) meta.append(link(t.url, when));
    if (t.stats && t.stats.views) { meta.append(' · '); meta.append(el('b', '', compact.format(t.stats.views))); meta.append(' visualizações'); }
    body.append(meta);
    if (t.stats) {
      const st = el('div', 'r-stats');
      const stat = (name, n, label) => { const s = el('span', '', ''); s.title = label; s.append(icon(name), document.createTextNode(n ? compact.format(n) : '')); s.setAttribute('aria-label', label + ': ' + n); return s; };
      st.append(stat('reply', t.stats.replies, 'Respostas'), stat('repost', t.stats.reposts, 'Reposts'), stat('like', t.stats.likes, 'Curtidas'));
      const sv = stat('save', t.stats.bookmarks, 'Salvos'); sv.classList.add('on');
      st.append(sv);
      body.append(st);
    }

    const foot = el('footer', 'r-foot');
    foot.append(link(t.url, 'Abrir no X'));
    const copy = el('button', '', 'Copiar link');
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(t.url); toast('Link copiado.'); } catch (e) { toast('Não consegui copiar o link.'); } });
    foot.append(copy);
    for (const m of t.media) if (m.video) { foot.append(link(m.video, 'Abrir vídeo')); break; }
    if (inExtension) {
      const un = el('button', 'r-unsave', 'Tirar dos salvos');
      let armed = 0;
      un.addEventListener('click', () => {
        if (Date.now() - armed < 5000) { unsave([t.id]); un.disabled = true; un.textContent = 'Tirando…'; return; }
        armed = Date.now();
        un.textContent = 'Confirmar: tirar no X';
        setTimeout(() => { if (!un.disabled) un.textContent = 'Tirar dos salvos'; }, 5000);
      });
      foot.append(un);
    }
    reader.append(bar, body, foot);
    reader.hidden = false;
    markOpen(t.id);
    reader.tabIndex = -1;
    if (document.activeElement !== q) reader.focus({ preventScroll: true });
  }
  // Tira posts dos salvos no X (e do canvas). O resultado chega depois, pela extensão.
  async function unsave(ids) {
    if (!inExtension) { toast('Sem a extensão neste navegador: o canvas está em modo de leitura.'); return; }
    let r = null;
    try { r = await Ext.send({ type: 'xsc:unsave', ids }); } catch (e) {}
    if (!r) toast('A extensão não respondeu. Recarregue-a em chrome://extensions e tente de novo.');
    else if (!r.ok) toast(r.reason || 'Não consegui pedir ao X.');
    else toast(ids.length > 1 ? 'Tirando ' + ids.length + ' posts dos salvos no X…' : 'Tirando dos salvos no X…');
  }
  function hideReader() { reader.hidden = true; reader.textContent = ''; readerIt = null; markOpen(''); paintWhere(); }
  function closeReader() {
    if (reader.hidden) return;
    if (depth() > 0 && routeOf().p) { history.back(); return; } // o voltar do navegador faz o mesmo caminho
    hideReader();
    setRoute(legendCur ? { c: legendCur } : {}, false);
  }

  // ---------- menu de contexto ----------
  const menu = $('#menu');
  function hideMenu() { menu.hidden = true; }
  function menuItem(label, fn, color, checked) {
    const b = el('button');
    b.setAttribute('role', color ? 'menuitemradio' : 'menuitem');
    if (checked) b.setAttribute('aria-checked', 'true');
    if (color) { const dot = el('i'); dot.style.background = color; b.append(dot); }
    b.append(document.createTextNode(label));
    b.addEventListener('click', async () => { hideMenu(); await fn(); });
    return b;
  }
  stage.addEventListener('contextmenu', (ev) => {
    const card = ev.target.closest('.card');
    if (!card) return;
    ev.preventDefault();
    const t = state.byId.get(card.dataset.id).t;
    menu.textContent = '';
    menu.dataset.kind = 'card';
    menu.append(el('small', '', 'Mover para'));
    for (const c of state.cats) {
      menu.append(menuItem(c.name, async () => {
        delete state.layout.free[t.id];
        await setCategory(t, c.id);
        await DB.setMeta('layout', state.layout);
        rebuild();
      }, c.color, c.id === t.category));
    }
    menu.append(el('hr'));
    if (state.layout.free[t.id]) {
      menu.append(menuItem('Devolver ao grupo', async () => {
        delete state.layout.free[t.id];
        await DB.setMeta('layout', state.layout);
        rebuild();
      }));
    }
    if (t.categoryManual) {
      menu.append(menuItem('Voltar à categoria automática', async () => {
        t.categoryManual = false;
        t.category = t.folderCat || Cat.classify(t); // pasta do X vem antes do classificador
        await DB.patch(t.id, { category: t.category, categoryManual: false });
        rebuild();
      }));
    }
    menu.append(menuItem('Tirar dos salvos', async () => {
      if (confirm('Tirar este post dos seus salvos no X? Ele também sai do canvas.')) await unsave([t.id]);
    }));
    placeMenu(ev.clientX, ev.clientY);
  });
  function placeMenu(x, y) {
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  }
  // Menu "Mais": o que é raro (arquivo) e o estado da última leitura.
  const statusLines = [];
  function paintState() {
    const box = $('#state');
    box.textContent = '';
    for (const line of statusLines) box.append(el('span', '', line));
    if (inExtension) { const b = el('button', '', 'Sincronizar agora'); b.addEventListener('click', () => sync(false)); box.append(b); }
  }
  $('#back').addEventListener('click', goBack);
  // Filtros por tipo: um ligado de cada vez; clicar no ligado desliga.
  function paintKinds() {
    const box = $('#kinds');
    box.textContent = '';
    for (const [id, name, test] of KINDS) {
      const n = state.tweets.reduce((s, t) => s + (test(t) ? 1 : 0), 0);
      if (!n) continue;
      const b = el('button', '', name);
      b.setAttribute('aria-pressed', String(state.kind === id));
      b.addEventListener('click', () => { state.kind = state.kind === id ? '' : id; paintKinds(); applyQuery(); });
      box.append(b);
    }
  }
  $('#sort').addEventListener('change', (ev) => {
    state.sort = ev.target.value;
    if (!params.has('qa')) DB.setMeta('sort', state.sort);
    const open = readerIt && readerIt.t.id;
    rebuild();
    if (open) { readerIt = state.byId.get(open) || null; if (readerIt) flyToItem(readerIt); }
  });
  $('#more').addEventListener('click', (ev) => {
    if (!menu.hidden && menu.dataset.kind === 'more') { hideMenu(); return; }
    menu.textContent = '';
    menu.dataset.kind = 'more';
    if (inExtension) menu.append(menuItem('Sincronizar agora', () => sync(false)), menuItem('Conferir tudo', () => sync(true)));
    // Tela estreita não tem a legenda fixa: ela abre por aqui.
    if (innerWidth <= 820 && state.clusters.length) menu.append(menuItem('Categorias', () => $('#rail').classList.add('open')));
    menu.append(menuItem('Importar arquivo', pickFile), menuItem('Exportar JSON', exportFile));
    menu.append(menuItem('Copiar link desta vista', () => navigator.clipboard.writeText(location.href).then(() => toast('Link copiado'), () => toast('Não deu para copiar'))));
    if (statusLines.length && innerWidth <= 820) { // em tela larga o estado da leitura fica no trilho
      menu.append(el('hr'));
      for (const line of statusLines) menu.append(el('small', '', line));
    }
    const r = ev.currentTarget.getBoundingClientRect();
    placeMenu(r.right - 240, r.bottom + 8);
  });
  addEventListener('pointerdown', (ev) => { if (!menu.hidden && !menu.contains(ev.target) && !ev.target.closest('#more')) hideMenu(); }, true);
  addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#rail') && !ev.target.closest('#menu')) $('#rail').classList.remove('open'); }, true);
  $('#legend').addEventListener('click', () => $('#rail').classList.remove('open'));

  // ---------- busca (calculada uma vez por tecla, nunca por frame) ----------
  const q = $('#q');
  const countEl = el('em');
  $('.search').insertBefore(countEl, $('.search kbd'));
  function applyQuery() {
    const query = state.query;
    const kind = KINDS.find((k) => k[0] === state.kind);
    state.filtering = !!(query || kind);
    let hits = 0;
    for (const t of state.tweets) {
      t._hit = (!query || t._hay.includes(query)) && (!kind || kind[2](t));
      if (t._hit) hits++;
    }
    state.hits = hits;
    countEl.textContent = !state.filtering ? '' : hits ? hits + (hits === 1 ? ' resultado' : ' resultados') : 'nada encontrado';
    schedule();
    for (const c of state.clusters) {
      c.farDirty = true; c.farAt = 0;
      for (const it of c.items) if (it.node) it.node.classList.toggle('dim', state.filtering && !it.t._hit);
    }
  }
  let qTimer = 0;
  q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { state.query = q.value.trim().toLowerCase(); applyQuery(); }, 90);
  });

  function stepHit(d) {
    if (!state.filtering) return;
    const hits = [];
    for (const c of state.clusters) for (const it of c.items) if (it.t._hit) hits.push(it);
    if (!hits.length) return;
    const at = readerIt ? hits.indexOf(readerIt) : -1;
    // Sem post aberto, começa pela categoria que está de perto, não pelo primeiro resultado do acervo.
    const here = hits.filter((x) => x.c.cat.id === legendCur);
    const start = here.length ? hits.indexOf(d > 0 ? here[0] : here[here.length - 1]) : d > 0 ? 0 : hits.length - 1;
    const i = at < 0 ? start : (at + d + hits.length) % hits.length;
    openReader(hits[i].t);
    flyToItem(hits[i]);
    countEl.textContent = (i + 1) + ' de ' + hits.length;
  }
  // Com busca ativa, as setas andam só pelos resultados. No campo: ↓ ↑ e Enter sempre;
  // ← → também, depois que um resultado já está aberto (antes disso elas movem o cursor do texto).
  const NAV = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1, j: 1, k: -1 };
  q.addEventListener('keydown', (ev) => {
    const side = ev.key === 'ArrowRight' || ev.key === 'ArrowLeft';
    const d = ev.key === 'Enter' ? (ev.shiftKey ? -1 : 1) : ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || (side && !reader.hidden && state.filtering) ? NAV[ev.key] : 0;
    if (!d || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    clearTimeout(qTimer);
    const v = q.value.trim().toLowerCase();
    if (v !== state.query) { state.query = v; applyQuery(); }
    stepHit(d);
  });

  const mid = () => [innerWidth / 2, innerHeight / 2];
  addEventListener('keydown', (ev) => {
    const typing = document.activeElement === q;
    if (ev.key === 'Escape') {
      hideMenu();
      if (!reader.hidden) { closeReader(); return; }
      if (typing || state.query) { q.value = ''; state.query = ''; applyQuery(); q.blur(); }
      return;
    }
    if (typing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === '/') { ev.preventDefault(); q.focus(); q.select(); }
    else if (state.filtering && ev.key in NAV) { ev.preventDefault(); stepHit(NAV[ev.key]); }
    else if (ev.key === '0') flyHome();
    else if (!reader.hidden && ev.key in NAV) { ev.preventDefault(); stepReader(NAV[ev.key]); }
    else if (/^[1-9]$/.test(ev.key) && state.clusters[ev.key - 1]) goCluster(state.clusters[ev.key - 1]);
    else if (ev.key === 'r' || ev.key === 'R') { tgt.rx = tgt.ry = 0; schedule(); }
    else if (ev.key === '+' || ev.key === '=') dolly(...mid(), 1.3);
    else if (ev.key === '-') dolly(...mid(), 1 / 1.3);
  });

  $('#zin').addEventListener('click', () => dolly(...mid(), 1.3));
  $('#zout').addEventListener('click', () => dolly(...mid(), 1 / 1.3));
  zpct.addEventListener('click', () => { const f = focusCluster(tgt.z); if (f) dolly(...mid(), 1 / scaleOf(f, tgt.z)); });
  $('#fit').addEventListener('click', flyHome);
  let resizeTimer = 0;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(schedule, 80); });

  // ---------- aviso ----------
  let toastTimer = 0;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
  }

  // ---------- importar, exportar, sincronizar ----------
  function parseFile(text) {
    let rows;
    try {
      const j = JSON.parse(text);
      rows = Array.isArray(j) ? j : Array.isArray(j.tweets) ? j.tweets : [j];
    } catch (e) {
      rows = text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch (e2) { return null; } });
    }
    return rows.map(Parse.fromImport).filter(Boolean);
  }
  async function importText(text) {
    const list = parseFile(text);
    if (!list.length) { toast('Não achei posts nesse arquivo.'); return; }
    const first = state.tweets.length === 0;
    const { added } = await DB.upsert(list);
    await load();
    if (first) snapHome();
    toast(added + ' posts novos, ' + (list.length - added) + ' já estavam aqui.');
  }
  const file = $('#file');
  const pickFile = () => file.click();
  $('#import2').addEventListener('click', pickFile);
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (f) await importText(await f.text());
  });
  function exportFile() {
    const tweets = state.tweets.filter((t) => !t._synthetic).map((t) => { const o = Object.assign({}, t); delete o._hay; delete o._hit; return o; });
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), tweets, layout: state.layout }, null, 1)], { type: 'application/json' });
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'kipa-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  // full: confere a lista inteira e as pastas; senão lê só até encontrar o que já está aqui.
  async function sync(full) {
    if (!inExtension) { toast('Sem a extensão neste navegador: o canvas está em modo de leitura.'); return; }
    let r = null;
    try { r = await Ext.send({ type: 'xsc:sync', full: !!full }); } catch (e) {}
    toast(r && r.started === false ? 'Já há uma leitura em andamento.' : full ? 'Conferindo todos os salvos em segundo plano…' : 'Lendo os salvos novos em segundo plano…');
  }
  $('#sync2').addEventListener('click', () => sync(true));
  if (innerWidth < 520) $('#q').placeholder = 'Buscar';

  // ---------- carga ----------
  function snapHome() { Object.assign(tgt, state.home, { rx: 0, ry: 0 }); Object.assign(cam, tgt); schedule(); }

  async function load() {
    const [rows, custom] = await Promise.all([DB.all(), DB.getMeta('cats')]);
    state.cats = Cat.CATEGORIES.concat(Array.isArray(custom) ? custom : []).map((c) => ({ id: c.id, name: c.name, color: c.color }));
    for (const t of rows) {
      t.media = t.media || []; t.links = t.links || []; t.text = t.text || '';
      t.handle = t.handle || ''; t.name = t.name || '';
      t._hay = (t.text + ' ' + t.handle + ' ' + t.name + ' ' + t.links.join(' ')).toLowerCase();
    }
    // ?stress=N multiplica os posts só na memória, para medir folga de performance.
    const mult = Math.min(20, Number(params.get('stress')) || 1);
    let all = rows;
    for (let m = 1; m < mult; m++) all = all.concat(rows.map((t) => Object.assign({}, t, { id: t.id + 'x' + m, _synthetic: true })));
    state.tweets = all;
    const ids = new Set(all.map((t) => t.id));
    for (const id of Object.keys(state.layout.free)) if (!ids.has(id)) delete state.layout.free[id];
    rebuild();
  }

  // ---------- medição: ?perf=1 faz um voo roteirizado e escreve os números na página ----------
  async function perfRun() {
    const times = [];
    const step = () => {
      const t0 = performance.now();
      render();
      void scene.offsetWidth; // força estilo e layout para entrarem na conta
      times.push(performance.now() - t0);
    };
    const settle = () => { let guard = 0; do { step(); } while (pending && guard++ < 400); };
    const route = [state.home];
    for (const c of state.clusters) {
      const s = 0.8;
      route.push({ x: c.x + c.w / 2, y: c.y + innerHeight / 2 / s, z: F + c.depth - F / s });
      route.push({ x: c.x + c.w * 0.9, y: c.y + c.h * 0.8, z: F + c.depth - F / s });
    }
    route.push(state.home);
    stats.peak = 0;
    for (let i = 0; i < route.length - 1; i++) {
      for (let k = 0; k <= 60; k++) {
        const p = k / 60;
        for (const key of ['x', 'y', 'z']) cam[key] = route[i][key] + (route[i + 1][key] - route[i][key]) * p;
        cam.ry = Math.sin(p * Math.PI) * 14;
        step();
      }
      settle();
    }
    cam.ry = 0;
    Object.assign(cam, state.home); Object.assign(tgt, cam);
    settle();
    times.sort((a, b) => a - b);
    const pct = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(2);
    const out = el('pre');
    out.id = 'perf';
    out.textContent = 'PERF posts=' + state.tweets.length + ' frames=' + times.length + ' mediana=' + pct(0.5) + 'ms p95=' + pct(0.95) +
      'ms p99=' + pct(0.99) + 'ms max=' + times[times.length - 1].toFixed(2) + 'ms pico_cards=' + stats.peak +
      ' nos_dom=' + document.querySelectorAll('#world *').length;
    document.body.append(out);
  }

  (async function init() {
    await Ext.ready;
    inExtension = Ext.mode !== 'file';
    const [layout, saved, sort] = await Promise.all([DB.getMeta('layout'), DB.getMeta('cam'), DB.getMeta('sort')]);
    if (SORTS[sort]) { state.sort = sort; $('#sort').value = sort; }
    if (layout) state.layout = { clusters: layout.clusters || {}, free: layout.free || {} };
    await load();
    if (!inExtension && !state.tweets.length) {
      // Fora da extensão (servidor local de desenvolvimento): carrega a amostra servida ao lado.
      try { const r = await fetch('/dev-seed.jsonl'); if (r.ok) await importText(await r.text()); } catch (e) {}
    }
    if (saved && isFinite(saved.z) && !params.has('perf') && !params.has('qa')) {
      Object.assign(tgt, saved); Object.assign(cam, tgt); schedule();
      // Câmera salva que não mostra nada (dados mudaram muito): volta para a vista geral.
      if (!state.clusters.some((c) => onScreen(c, cam.x, cam.y, cam.z, 0))) snapHome();
    } else snapHome();
    if (params.has('perf')) { await perfRun(); return; }
    if (!inExtension) { statusLines.push('Só leitura: extensão não detectada neste navegador'); }
    paintState();
    // Link direto para post sempre abre. Para categoria, só move a câmera se a câmera guardada não estiver nela
    // (recarregar a página não pode tirar a pessoa de onde estava).
    { const r = routeOf(), f = focusCluster(cam.z, cam.x, cam.y);
      if (r.p || (r.c && !(f && f.cat.id === r.c && scaleOf(f, cam.z) >= S_LOD))) applyRoute(); }
    if (params.has('open')) { // só para conferência visual: abre o leitor direto num post
      const it = state.byId.get(params.get('open')) || state.clusters[0].items.find((i) => i.t.media.length);
      if (it) { openReader(it.t); if (params.has('embed')) { const b = reader.querySelector('.r-note button, .r-poster button'); if (b) b.click(); } }
    }
    if (inExtension) {
      Promise.resolve(Ext.send({ type: 'xsc:hello' })).then((r) => {
        const ls = r && r.lastSync;
        const hora = ls ? new Date(ls.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        const leitura = !ls ? 'Ainda sem leitura automática'
          : !ls.ok ? 'Leitura de ' + hora + ' não viu a lista de salvos (sem login no X?)'
          : 'Última leitura ' + hora + ': ' + (ls.count | 0) + ' lidos' + (ls.complete ? ', lista inteira' : '') + (ls.removed ? ', ' + ls.removed + ' tirados' : '');
        statusLines.length = 0;
        statusLines.push(leitura);
        if (ls && ls.note) statusLines.push(ls.note);
        statusLines.push(r && r.hostOk ? 'Arquivo para agentes ativo' : 'Arquivo para agentes: rode ./setup.sh');
        if (r && r.version) statusLines.push('Extensão ' + r.version);
        paintState();
      }).catch(() => {});
      let reloadTimer = 0;
      Ext.onChanged((msg) => {
        const first = state.tweets.length === 0;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(async () => { await load(); if (first) snapHome(); }, 250);
        if (msg.syncDone) toast(msg.ok === false ? 'A leitura não encontrou a lista de salvos. Você está logado no X?' : 'Leitura concluída: ' + (msg.count | 0) + ' posts lidos' + (msg.removed ? ', ' + msg.removed + ' tirados do canvas.' : '.'));
        if (Array.isArray(msg.unsaved) && msg.unsaved.length) { if (readerIt && msg.unsaved.includes(readerIt.t.id)) closeReader(); toast(msg.unsaved.length > 1 ? msg.unsaved.length + ' posts tirados dos salvos.' : 'Post tirado dos salvos.'); }
        if (Array.isArray(msg.unsaveFailed) && msg.unsaveFailed.length) { toast('O X não deixou tirar dos salvos (' + (msg.unsaveFailed[0].reason || 'sem resposta') + '). Abra o post no X e tire por lá.'); const b = reader.querySelector('.r-unsave'); if (b) { b.disabled = false; b.textContent = 'Tirar dos salvos'; } }
      });
    }
  })();
})();

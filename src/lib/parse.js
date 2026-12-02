// Leitura tolerante das respostas GraphQL do X. Sem dependências: roda no MAIN world,
// no service worker, na página do canvas e no node (testes).
(function (root) {
  function unwrap(n) {
    return n && typeof n === 'object' && n.tweet && typeof n.tweet.rest_id === 'string' ? n.tweet : n;
  }

  function isTweet(n) {
    if (!n || typeof n !== 'object' || typeof n.rest_id !== 'string') return false;
    if (n.__typename === 'User') return false;
    const l = n.legacy;
    if (!l || typeof l !== 'object') return false;
    return 'full_text' in l || !!n.note_tweet;
  }

  function userOf(t) {
    const u = (t.core && t.core.user_results && t.core.user_results.result) || {};
    const l = u.legacy || {};
    const c = u.core || {};
    return {
      handle: c.screen_name || l.screen_name || '',
      name: c.name || l.name || '',
      avatar: (u.avatar && u.avatar.image_url) || l.profile_image_url_https || '',
    };
  }

  function decode(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function textOf(t) {
    const l = t.legacy || {};
    const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || l.full_text || '';
    const urls = (note && note.entity_set && note.entity_set.urls) || (l.entities && l.entities.urls) || [];
    const media = (l.extended_entities && l.extended_entities.media) || (l.entities && l.entities.media) || [];
    for (const m of media) if (m && m.url) text = text.split(m.url).join('');
    const links = [];
    for (const u of urls) {
      if (!u || !u.url) continue;
      const full = u.expanded_url || u.url;
      text = text.split(u.url).join(u.display_url || full);
      if (/^https?:\/\//.test(full)) links.push(full);
    }
    return { text: decode(text).trim(), links };
  }

  function mediaOf(t) {
    const l = t.legacy || {};
    const media = (l.extended_entities && l.extended_entities.media) || [];
    const out = [];
    for (const m of media) {
      if (!m || !m.media_url_https) continue;
      const o = m.original_info || {};
      const item = { type: m.type === 'photo' ? 'photo' : m.type === 'animated_gif' ? 'gif' : 'video', thumb: m.media_url_https, w: o.width || 0, h: o.height || 0 };
      const variants = (m.video_info && m.video_info.variants) || [];
      let best = null;
      for (const v of variants) {
        if (!v || v.content_type !== 'video/mp4' || typeof v.url !== 'string') continue;
        if (!best || (v.bitrate || 0) > (best.bitrate || 0)) best = v;
      }
      if (best) item.video = best.url;
      if (m.video_info && m.video_info.duration_millis) item.duration = Math.round(m.video_info.duration_millis / 1000);
      if (m.ext_alt_text) item.alt = String(m.ext_alt_text).slice(0, 600);
      out.push(item);
    }
    return out;
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0; };

  // Números públicos do post, como o X mostra embaixo dele.
  function statsOf(t) {
    const l = t.legacy || {};
    const s = { replies: num(l.reply_count), reposts: num(l.retweet_count) + num(l.quote_count), likes: num(l.favorite_count), bookmarks: num(l.bookmark_count), views: num(t.views && t.views.count) };
    return s.replies || s.reposts || s.likes || s.bookmarks || s.views ? s : null;
  }

  // Cartão de link (prévia com título e imagem), quando o post tem um.
  function cardOf(t) {
    const bv = t.card && t.card.legacy && t.card.legacy.binding_values;
    if (!Array.isArray(bv)) return null;
    const get = (k) => { const e = bv.find((x) => x && x.key === k); return e && e.value ? e.value : null; };
    const str = (k) => { const v = get(k); return v && typeof v.string_value === 'string' ? v.string_value : ''; };
    const img = (k) => { const v = get(k); return v && v.image_value && typeof v.image_value.url === 'string' ? v.image_value.url : ''; };
    const title = str('title');
    if (!title) return null;
    return { title: title.slice(0, 200), description: str('description').slice(0, 300), domain: (str('vanity_url') || str('domain')).slice(0, 80), image: img('thumbnail_image_large') || img('summary_photo_image_large') || img('thumbnail_image') || img('photo_image_full_size_large'), url: str('card_url') };
  }

  const verifiedOf = (t) => { const u = (t.core && t.core.user_results && t.core.user_results.result) || {}; return !!(u.is_blue_verified || (u.verification && u.verification.verified)); };

  function normalize(raw, sortIndex) {
    const t = unwrap(raw);
    const l = t.legacy || {};
    const user = userOf(t);
    const { text, links } = textOf(t);
    const d = l.created_at ? new Date(l.created_at) : null;
    let quoted = null;
    const q = unwrap(t.quoted_status_result && t.quoted_status_result.result);
    if (isTweet(q)) {
      const qu = userOf(q);
      const qd = q.legacy && q.legacy.created_at ? new Date(q.legacy.created_at) : null;
      quoted = { id: q.rest_id, handle: qu.handle, name: qu.name, avatar: qu.avatar, verified: verifiedOf(q), createdAt: qd && !isNaN(qd) ? qd.toISOString() : '', text: textOf(q).text.slice(0, 1200), media: mediaOf(q).slice(0, 4) };
    }
    const extra = {};
    const stats = statsOf(t);
    if (stats) extra.stats = stats;
    const card = cardOf(t);
    if (card) extra.card = card;
    if (verifiedOf(t)) extra.verified = true;
    if (l.in_reply_to_screen_name) extra.replyTo = String(l.in_reply_to_screen_name).slice(0, 40);
    return Object.assign(extra, {
      id: t.rest_id,
      url: 'https://x.com/' + (user.handle || 'i') + '/status/' + t.rest_id,
      handle: user.handle,
      name: user.name,
      avatar: user.avatar,
      createdAt: d && !isNaN(d) ? d.toISOString() : '',
      text,
      media: mediaOf(t),
      links,
      quoted,
      order: sortIndex ? String(sortIndex) : '',
    });
  }

  // Cursor da próxima página de uma linha do tempo ('' quando não há).
  function bottomCursor(json) {
    let out = '';
    (function walk(node, depth) {
      if (out || !node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) { for (const v of node) walk(v, depth + 1); return; }
      if (node.cursorType === 'Bottom' && typeof node.value === 'string') { out = node.value; return; }
      if (isTweet(unwrap(node))) return;
      for (const k in node) walk(node[k], depth + 1);
    })(json, 0);
    return out;
  }

  // Quantas entradas a página trouxe, sem contar os cursores. Zero = fim da lista.
  // (Página só com posts indisponíveis tem entradas e nenhum post lido: não é o fim.)
  function entryCount(json) {
    let n = 0;
    (function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 14) return;
      if (Array.isArray(node)) { for (const v of node) walk(v, depth + 1); return; }
      if (typeof node.entryId === 'string') { if (!node.entryId.startsWith('cursor-')) n++; return; }
      for (const k in node) walk(node[k], depth + 1);
    })(json, 0);
    return n;
  }

  // Pastas dos salvos (BookmarkFoldersSlice): [{ id, name }].
  function extractFolders(json) {
    const out = [];
    (function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) { for (const v of node) walk(v, depth + 1); return; }
      const sl = node.bookmark_collections_slice;
      if (sl && Array.isArray(sl.items)) {
        for (const it of sl.items) if (it && /^\d+$/.test(String(it.id)) && typeof it.name === 'string') out.push({ id: String(it.id), name: it.name.slice(0, 60) });
        return;
      }
      for (const k in node) walk(node[k], depth + 1);
    })(json, 0);
    return out;
  }

  // Devolve os posts de primeiro nível de uma resposta (não desce em citações).
  function extractTweets(json) {
    const out = [];
    const seen = new Set();
    (function walk(node, sortIndex, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) {
        for (const v of node) walk(v, sortIndex, depth + 1);
        return;
      }
      if (node.promotedMetadata) return;
      if (typeof node.entryId === 'string') {
        if (node.entryId.startsWith('promoted')) return;
        if (node.sortIndex) sortIndex = node.sortIndex;
      }
      const cand = unwrap(node);
      if (isTweet(cand)) {
        if (!seen.has(cand.rest_id)) {
          seen.add(cand.rest_id);
          try { out.push(normalize(cand, sortIndex)); } catch (e) { /* nó fora do padrão: ignora só ele */ }
        }
        return;
      }
      for (const k in node) walk(node[k], sortIndex, depth + 1);
    })(json, '', 0);
    return out;
  }

  // Aceita o formato exportado por esta extensão e o JSONL do alreadysolved.
  function fromImport(r) {
    if (!r || typeof r !== 'object') return null;
    const id = String(r.id || '');
    if (!/^\d+$/.test(id)) return null;
    if ('texto' in r || 'autor' in r) {
      return {
        id,
        url: r.url || 'https://x.com/' + (r.autor || 'i') + '/status/' + id,
        handle: r.autor || '',
        name: r.nome || '',
        avatar: '',
        createdAt: r.data || '',
        text: decode(r.texto || ''),
        media: (r.midia || []).filter((m) => m && m.url).map((m) => ({ type: m.tipo === 'photo' ? 'photo' : 'video', thumb: m.url, w: 0, h: 0 })),
        partial: true,
        links: (r.urls_externas || []).filter((u) => typeof u === 'string'),
        quoted: null,
        order: '',
      };
    }
    return {
      id,
      url: r.url || 'https://x.com/i/status/' + id,
      handle: r.handle || '',
      name: r.name || '',
      avatar: r.avatar || '',
      createdAt: r.createdAt || '',
      text: r.text || '',
      media: Array.isArray(r.media) ? r.media : [],
      links: Array.isArray(r.links) ? r.links : [],
      quoted: r.quoted || null,
      stats: r.stats || undefined,
      card: r.card || undefined,
      verified: r.verified || undefined,
      replyTo: r.replyTo || undefined,
      order: r.order || '',
      category: r.category,
      categoryManual: !!r.categoryManual,
      savedAt: r.savedAt,
      partial: r.partial || undefined,
    };
  }

  // Diz se uma resposta de salvos merece virar amostra de diagnóstico.
  // Só conta resposta com linha do tempo ("instructions"): a lista de pastas (BookmarkFoldersSlice) não tem posts mesmo.
  function sampleReason(op, tweets, text) {
    if (!/Bookmark/.test(String(op || ''))) return '';
    if (!tweets.length) return typeof text === 'string' && text.length > 3000 && text.includes('"instructions"') ? 'salvos sem posts' : '';
    return tweets.some((t) => (t.media || []).some((m) => m.type !== 'photo' && !m.video)) ? 'vídeo sem mp4' : '';
  }

  const api = { extractTweets, normalize, fromImport, sampleReason, bottomCursor, extractFolders, entryCount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.__xscParse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

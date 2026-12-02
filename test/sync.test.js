const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/lib/sync.js');
const P = require('../src/lib/parse.js');

test('para depois de 5 conhecidos seguidos', () => {
  const s = S.scanner({ stopAfter: 5 });
  assert.equal(s.feed([false, true, true, true, true]), false);
  assert.equal(s.feed([false, true, true, true, true]), false); // a sequência quebrou no novo
  assert.equal(s.feed([true]), true);
  assert.equal(s.scanned, 11);
});

test('profundidade mínima segura a parada; teto encerra', () => {
  const s = S.scanner({ stopAfter: 5, minDepth: 20 });
  assert.equal(s.feed(Array(10).fill(true)), false);
  assert.equal(s.feed(Array(10).fill(true)), true);
  const m = S.scanner({ stopAfter: 5, maxDepth: 3 });
  assert.equal(m.feed([false, false, false]), true);
});

test('profundidade varia entre leituras e fica inteira quando faz tempo', () => {
  assert.deepEqual(S.planDepth(1, 0), { full: false, minDepth: 0 });
  assert.equal(S.planDepth(2, 0).minDepth, 60);
  assert.equal(S.planDepth(4, 0).minDepth, 200);
  assert.equal(S.planDepth(12, 0).full, true);
  assert.equal(S.planDepth(1, 8).full, true);
});

const posts = [
  { id: '1', order: '100' }, { id: '2', order: '90' }, { id: '3', order: '80' }, { id: '4', order: '70' }, { id: '5', order: '' },
];

test('leitura parcial só tira o que estava na faixa lida', () => {
  const r = S.reconcile(posts, [{ id: '1', order: '100' }, { id: '3', order: '80' }], false, 0);
  assert.deepEqual(r.gone, ['2']); // o 4 está abaixo do último lido; o 5 não tem posição
});

test('leitura inteira tira tudo o que não apareceu, menos o recém-salvo', () => {
  const r = S.reconcile(posts.concat([{ id: '6', order: '', savedAt: 5000 }]), [{ id: '1', order: '100' }, { id: '2', order: '90' }, { id: '3', order: '80' }], true, 4000);
  assert.deepEqual(r.gone, ['4', '5']);
});

test('sumiço em massa é tratado como suspeito e nada sai', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ id: String(i + 1), order: String(1000 - i) }));
  const r = S.reconcile(many, [{ id: '1', order: '1000' }], true, 0);
  assert.equal(r.suspicious, true);
  assert.deepEqual(r.gone, []);
  assert.equal(r.wouldRemove, 199);
});

test('pasta vira categoria; nome igual a uma existente funde', () => {
  const cats = [{ id: 'ia', name: 'IA e agentes' }, { id: 'design', name: 'Design' }];
  assert.equal(S.slugify('Design & Frontend'), 'design-e-frontend');
  assert.deepEqual(S.folderCategory({ id: '9', name: 'IA & Agentes' }, cats), { id: 'ia', create: null });
  const fc = S.folderCategory({ id: '7', name: 'Design & Frontend' }, cats);
  assert.equal(fc.id, 'design-e-frontend');
  assert.deepEqual(fc.create, { id: 'design-e-frontend', name: 'Design & Frontend', folder: '7' });
  assert.equal(S.folderCategory({ id: '7', name: 'Outro nome' }, cats.concat([fc.create])).id, 'design-e-frontend'); // pasta renomeada segue na mesma categoria
  assert.equal(S.folderCategory({ id: '123456789', name: '🔥' }, cats).id, 'pasta-456789');
});

test('cursor de fim de página, pastas, métricas, cartão e citação completa', () => {
  const user = (sn) => ({ result: { __typename: 'User', rest_id: '9', is_blue_verified: true, core: { screen_name: sn, name: sn }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' } } });
  const tw = (id, extra) => Object.assign({ __typename: 'Tweet', rest_id: id, core: { user_results: user('ana') }, views: { count: '1200' },
    legacy: { created_at: 'Tue Nov 24 12:41:08 +0000 2026', full_text: 'oi', entities: { urls: [] }, favorite_count: 7, retweet_count: 2, quote_count: 1, reply_count: 3, bookmark_count: 4 } }, extra);
  const json = { data: { bookmark_timeline_v2: { timeline: { instructions: [{ entries: [
    { entryId: 'tweet-1', sortIndex: '50', content: { itemContent: { tweet_results: { result: tw('1', {
      quoted_status_result: { result: tw('2', {}) },
      card: { legacy: { binding_values: [{ key: 'title', value: { string_value: 'Título' } }, { key: 'domain', value: { string_value: 'ex.com' } }, { key: 'thumbnail_image_large', value: { image_value: { url: 'https://pbs.twimg.com/card.jpg' } } }] } },
    }) } } } },
    { entryId: 'cursor-bottom-1', sortIndex: '1', content: { cursorType: 'Bottom', value: 'CURSOR' } },
  ] }] } } } };
  assert.equal(P.bottomCursor(json), 'CURSOR');
  const [t] = P.extractTweets(json);
  assert.deepEqual(t.stats, { replies: 3, reposts: 3, likes: 7, bookmarks: 4, views: 1200 });
  assert.equal(t.verified, true);
  assert.equal(t.card.title, 'Título');
  assert.equal(t.card.image, 'https://pbs.twimg.com/card.jpg');
  assert.equal(t.quoted.id, '2');
  assert.equal(t.quoted.avatar, 'https://pbs.twimg.com/a.jpg');
  assert.deepEqual(P.extractFolders({ data: { viewer: { user_results: { result: { bookmark_collections_slice: { items: [{ id: '77', name: 'Design & Frontend' }, { id: 'x', name: 'ruim' }] } } } } } }), [{ id: '77', name: 'Design & Frontend' }]);
  assert.equal(P.bottomCursor({ a: 1 }), '');
});

// ---- laço da leitura conduzida ----
const mk = (ids, cursor, extra) => Object.assign({ ok: true, tweets: ids.map((id) => ({ id: String(id), order: String(1000 - id) })), cursor, entries: ids.length }, extra);
function harness(pages, knownSet) {
  const calls = [];
  return {
    calls,
    io: {
      save: async (tweets) => tweets.map((t) => knownSet.has(t.id)),
      next: async (cursor) => { calls.push(cursor); return pages[cursor] || null; },
      pause: async () => {},
    },
  };
}

test('leitura inteira vai até a página sem entradas e marca completa', async () => {
  const h = harness({ c1: mk([3, 4], 'c2'), c2: mk([], 'c3') }, new Set(['1', '2', '3', '4']));
  const r = await S.runRead({ full: true }, mk([1, 2], 'c1'), h.io);
  assert.equal(r.complete, true);
  assert.equal(r.count, 4);
  assert.deepEqual(r.seen.map((s) => s.id), ['1', '2', '3', '4']);
});

test('página só com posts indisponíveis não é o fim da lista', async () => {
  const h = harness({ c1: mk([], 'c2', { entries: 3 }), c2: mk([5], 'c3'), c3: mk([], '') }, new Set());
  const r = await S.runRead({ full: true }, mk([1], 'c1'), h.io);
  assert.equal(r.complete, true);
  assert.deepEqual(r.seen.map((s) => s.id), ['1', '5']);
});

test('leitura incremental para em 5 conhecidos seguidos, sem marcar completa', async () => {
  const h = harness({ c1: mk([4, 5, 6, 7, 8], 'c2'), c2: mk([9, 10], 'c3') }, new Set(['2', '3', '4', '5', '6', '7', '8', '9']));
  const r = await S.runRead({ full: false, minDepth: 0 }, mk([1, 2, 3], 'c1'), h.io);
  assert.equal(r.complete, false);
  assert.deepEqual(h.calls, ['c1']); // parou na segunda página
  assert.equal(r.seen.length, 8);
});

test('falha do paginador encerra sem marcar completa', async () => {
  const h = harness({ c1: { ok: false, reason: 'http 403', tweets: [] } }, new Set());
  const r = await S.runRead({ full: true }, mk([1, 2], 'c1'), h.io);
  assert.equal(r.pagerFailed, true);
  assert.equal(r.complete, false);
  assert.equal(r.reason, 'http 403');
});

test('página repetida não conta duas vezes nem dispara a parada; cursor repetido encerra', async () => {
  const h = harness({ c1: mk([1, 2, 3, 4, 5, 6], 'c1') }, new Set());
  const r = await S.runRead({ full: false }, mk([1, 2, 3, 4, 5, 6], 'c1'), h.io);
  assert.equal(r.count, 6);
  assert.equal(r.pagerFailed, true);
  assert.equal(r.reason, 'cursor repetido');
});

test('contagem de entradas ignora cursores', () => {
  assert.equal(P.entryCount({ instructions: [{ entries: [{ entryId: 'tweet-1' }, { entryId: 'cursor-top-1' }, { entryId: 'cursor-bottom-1' }] }] }), 1);
  assert.equal(P.entryCount({ instructions: [{ entries: [{ entryId: 'cursor-bottom-1' }] }] }), 0);
});

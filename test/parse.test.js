// Fixture montado a partir dos caminhos documentados em 2026-11-06 na leitura real dos salvos
// (~/workspace/data/lince/pages/x.com/bookmarks-read-api.json). Prova a lógica do parser,
// não o schema vivo do X.
const test = require('node:test');
const assert = require('node:assert');
const { extractTweets, fromImport } = require('../src/lib/parse.js');
const { classify } = require('../src/lib/categorize.js');

const user = (sn, name) => ({ result: { __typename: 'User', rest_id: '99', core: { screen_name: sn, name }, avatar: { image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg' }, legacy: {} } });
const tweet = (id, text, extra = {}) => Object.assign({
  __typename: 'Tweet', rest_id: id, core: { user_results: user('alguem', 'Alguém') },
  legacy: { created_at: 'Tue Nov 24 12:41:08 +0000 2026', full_text: text, entities: { urls: [] } },
}, extra);
const entry = (id, result, sortIndex) => ({ entryId: 'tweet-' + id, sortIndex, content: { itemContent: { tweet_results: { result } } } });

const payload = { data: { bookmark_timeline_v2: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [
  entry('1', tweet('1', 'Novo repo &amp; CLI https://t.co/abc https://t.co/img', {
    legacy: { created_at: 'Tue Nov 24 12:41:08 +0000 2026', full_text: 'Novo repo &amp; CLI https://t.co/abc https://t.co/img',
      entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://github.com/a/b', display_url: 'github.com/a/b' }] },
      extended_entities: { media: [{ url: 'https://t.co/img', media_url_https: 'https://pbs.twimg.com/media/X.jpg', type: 'photo', original_info: { width: 800, height: 600 } }] } },
  }), '1900'),
  entry('2', { __typename: 'TweetWithVisibilityResults', tweet: tweet('2', 'cortado…', {
    note_tweet: { note_tweet_results: { result: { text: 'texto longo completo', entity_set: { urls: [] } } } },
    quoted_status_result: { result: tweet('777', 'post citado') },
  }) }, '1800'),
  { entryId: 'promoted-tweet-3', sortIndex: '1700', content: { itemContent: { tweet_results: { result: tweet('3', 'anúncio') }, promotedMetadata: {} } } },
  { entryId: 'cursor-bottom-1', sortIndex: '1', content: { value: 'CURSOR' } },
] }] } } } };

test('extrai só os posts de primeiro nível, sem anúncio nem citação', () => {
  const out = extractTweets(payload);
  assert.deepStrictEqual(out.map((t) => t.id), ['1', '2']);
});

test('normaliza texto, link, mídia, autor e ordem', () => {
  const [a, b] = extractTweets(payload);
  assert.strictEqual(a.text, 'Novo repo & CLI github.com/a/b');
  assert.deepStrictEqual(a.links, ['https://github.com/a/b']);
  assert.deepStrictEqual(a.media, [{ type: 'photo', thumb: 'https://pbs.twimg.com/media/X.jpg', w: 800, h: 600 }]);
  assert.strictEqual(a.handle, 'alguem');
  assert.strictEqual(a.url, 'https://x.com/alguem/status/1');
  assert.strictEqual(a.createdAt, '2026-11-24T12:41:08.000Z');
  assert.strictEqual(a.order, '1900');
  assert.strictEqual(b.text, 'texto longo completo');
  assert.strictEqual(b.quoted.text, 'post citado');
});

test('aceita o schema antigo de usuário e ignora lixo', () => {
  const old = { x: [{ rest_id: '5', core: { user_results: { result: { legacy: { screen_name: 'velho', name: 'Velho' } } } }, legacy: { full_text: 'oi' } }, null, 3, 'a'] };
  assert.strictEqual(extractTweets(old)[0].handle, 'velho');
  assert.deepStrictEqual(extractTweets({ data: null }), []);
});

test('importa o JSONL do alreadysolved', () => {
  const t = fromImport({ id: '10', autor: 'fulano', nome: 'Fulano', data: '2026-01-01T00:00:00+00:00', texto: 'oi', midia: [{ tipo: 'video', url: 'https://pbs.twimg.com/v.jpg' }], urls_externas: [] });
  assert.strictEqual(t.handle, 'fulano');
  assert.strictEqual(t.media[0].type, 'video');
  assert.strictEqual(fromImport({ id: 'abc' }), null);
});

test('classifica por palavra inteira e por domínio', () => {
  assert.strictEqual(classify({ text: 'Novo agente com Claude e MCP', links: [] }), 'ia');
  assert.strictEqual(classify({ text: 'olha isso', links: ['https://github.com/a/b'] }), 'dev');
  assert.strictEqual(classify({ text: 'pairar no ar', links: [] }), 'outros');
  assert.strictEqual(classify({ text: 'Tipografia e layout de landing', links: [] }), 'design');
});

test('vídeo: escolhe o mp4 de maior bitrate e guarda todas as mídias', () => {
  const t = tweet('9', 'vídeo', { legacy: { full_text: 'vídeo https://t.co/v', entities: { urls: [] }, extended_entities: { media: [
    { url: 'https://t.co/v', media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg', type: 'video', original_info: { width: 1280, height: 720 },
      video_info: { duration_millis: 14500, variants: [
        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
        { content_type: 'video/mp4', bitrate: 632000, url: 'https://video.twimg.com/low.mp4' },
        { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' }] } },
    { media_url_https: 'https://pbs.twimg.com/media/B.jpg', type: 'photo' }] } } });
  const [out] = extractTweets({ a: t });
  assert.strictEqual(out.media.length, 2);
  assert.strictEqual(out.media[0].video, 'https://video.twimg.com/high.mp4');
  assert.strictEqual(out.media[0].duration, 15);
  assert.strictEqual(out.text, 'vídeo');
});

// Regressão 2026-12-02: a lista de pastas dos salvos era gravada como "salvos sem posts".
test('lista de pastas dos salvos não vira amostra de diagnóstico', () => {
  const { sampleReason } = require('../src/lib/parse.js');
  const folders = JSON.stringify({ data: { viewer: { user_results: { result: { bookmark_collections_slice: { items: Array.from({ length: 80 }, (_, i) => ({ id: String(i), name: 'Pasta ' + i, media: { media_info: { original_img_url: 'https://pbs.twimg.com/media/x.png' } } })) } } } } } });
  assert.ok(folders.length > 3000);
  assert.strictEqual(sampleReason('BookmarkFoldersSlice', [], folders), '');
  const vazio = JSON.stringify({ data: { bookmark_timeline_v2: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [] }] } } }, pad: 'x'.repeat(4000) });
  assert.strictEqual(sampleReason('Bookmarks', [], vazio), 'salvos sem posts');
  assert.strictEqual(sampleReason('Bookmarks', [{ media: [{ type: 'video' }] }], ''), 'vídeo sem mp4');
  assert.strictEqual(sampleReason('HomeTimeline', [], vazio), '');
});

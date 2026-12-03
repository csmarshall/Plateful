import { test } from 'node:test';
import assert from 'node:assert/strict';

// share.js acts on import: each case loads a fresh copy against a fake address
let loads = 0;
async function open(search, pathname = '/') {
  const urls = [];
  globalThis.location = { search, pathname };
  globalThis.history = { replaceState: (_s, _t, url) => urls.push(url) };
  try {
    await import(`./share.js?case=${++loads}`);
  } finally {
    delete globalThis.location;
    delete globalThis.history;
  }
  return urls;
}

test('a shared link reaches the print page intact', async () => {
  const link = 'https://example.com/model?id=1&v=2#files';
  const [url] = await open(`?url=${encodeURIComponent(link)}`);
  assert.equal(new URLSearchParams(url.split('?')[1]).get('link'), link);
  assert.ok(url.startsWith('/#/print?'));
  assert.deepEqual(await open('?text=abc'), ['/#/print?link=abc']);
  assert.deepEqual(await open('?text=Look+at+this&url=abc', '/plateful/'), ['/plateful/#/print?link=abc']);
  assert.deepEqual(await open(''), []);
});

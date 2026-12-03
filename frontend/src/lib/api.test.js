import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { api, get, post, put, patch, del, setUnauthorizedHandler } from './api.js';
import { uploadFile } from './upload.js';

const real = { fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest };
afterEach(() => {
  Object.assign(globalThis, real);
  if (!real.XMLHttpRequest) delete globalThis.XMLHttpRequest;
  setUnauthorizedHandler(() => {});
});

// fake fetch that records its calls
function reply(status, body) {
  const calls = [];
  globalThis.fetch = async (...args) => (calls.push(args), new Response(body, { status }));
  return calls;
}

test('JSON requests carry the CSRF header and a JSON body', async () => {
  const calls = reply(200, '{"ok":true}');
  assert.deepEqual(await post('/printers/1/pause'), { ok: true });
  const [url, o] = calls[0];
  assert.equal(url, '/api/printers/1/pause');
  assert.deepEqual([o.method, o.body, o.headers['X-Plateful'], o.headers['Content-Type']], ['POST', '{}', '1', 'application/json']);
  for (const [send, method, body] of [[put, 'PUT', '{"a":1}'], [patch, 'PATCH', '{"a":1}'], [del, 'DELETE', undefined]]) {
    await (send === del ? del('/x') : send('/x', { a: 1 }));
    assert.deepEqual([calls.at(-1)[1].method, calls.at(-1)[1].body], [method, body]);
  }
  assert.equal(await (await api('/file', { raw: true })).text(), '{"ok":true}'); // raw: the response itself
});

test('backend errors become translatable codes', async () => {
  for (const [status, body, code] of [
    [409, '{"detail":{"code":"plate_not_clear"}}', 'plate_not_clear'],
    [422, '{"detail":[{"msg":"field required"}]}', 'invalid_input'],
    [502, '<html>Bad Gateway</html>', 'http_502'],
    [500, '', 'http_500'],
  ]) {
    reply(status, body);
    await assert.rejects(api('/x'), { status, code });
  }
  reply(409, '{"detail":{"code":"busy","job":7}}'); // the UI fills its message from the details
  await assert.rejects(api('/x'), { data: { code: 'busy', job: 7 } });
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  await assert.rejects(api('/x'), { status: 0, code: 'network' });
});

test('only an expired login triggers the logout, except where the caller expects it', async () => {
  let calls = 0;
  setUnauthorizedHandler(() => calls++);
  for (const [status, options, expected] of [[401, {}, 1], [401, { quiet401: true }, 1], [403, {}, 1], [500, {}, 1], [401, {}, 2]]) {
    reply(status, '');
    await assert.rejects(api('/x', options));
    assert.equal(calls, expected, `after ${status} ${JSON.stringify(options)}`);
  }
});

test('get passes its options on; a form is sent as it is', async () => {
  let logouts = 0;
  setUnauthorizedHandler(() => logouts++);
  const refused = reply(401, '');
  await assert.rejects(get('/auth/state', { quiet401: true }));
  assert.equal(logouts, 0);
  assert.equal(refused[0][1].method, 'GET');
  const calls = reply(200, '');
  const form = new FormData();
  await api('/x', { method: 'POST', form });
  assert.equal(calls[0][1].body, form);
});

// minimal XMLHttpRequest: answers as soon as it is sent
function fakeXhr(status, responseText) {
  const seen = {};
  globalThis.XMLHttpRequest = class {
    upload = {};
    open(method, url) { Object.assign(seen, { method, url }); }
    setRequestHeader(k, v) { seen[k] = v; }
    send(form) {
      Object.assign(seen, { file: form.get('file'), cookies: this.withCredentials });
      this.upload.onprogress({ lengthComputable: true, loaded: 10, total: 10 });
      this.upload.onload();
      Object.assign(this, { status, responseText });
      if (status) this.onload();
      else this.onerror();
    }
  };
  return seen;
}

test('upload sends the file under its name and reports progress', async () => {
  const seen = fakeXhr(200, '{"id":5}');
  const progress = [];
  const file = new File(['solid'], 'Würfel.stl');
  assert.deepEqual(await uploadFile(file, (p) => progress.push(p)), { id: 5 });
  assert.deepEqual([seen.method, seen.url, seen['X-Plateful'], seen.file.name], ['POST', '/api/files', '1', 'Würfel.stl']);
  assert.equal(await seen.file.text(), 'solid');
  assert.deepEqual(progress, [0.99, 1]); // 100 % only once everything is sent
  assert.equal(seen.cookies, true); // the session cookie goes along
  await uploadFile(file, undefined, '/api/restore');
  assert.equal(seen.url, '/api/restore');
});

test('a refused or broken upload rejects with a code', async () => {
  for (const [status, body, code] of [[413, '{"detail":{"code":"too_large"}}', 'too_large'], [500, 'oops', 'http_500'], [0, '', 'network']]) {
    fakeXhr(status, body);
    await assert.rejects(uploadFile(new File(['x'], 'a.stl')), { status, code });
  }
});

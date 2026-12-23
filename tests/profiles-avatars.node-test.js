import { eq } from 'drizzle-orm';
import { uninstallExtension } from 'kempo/server/sdk.js';
import { invalidateScopeCache } from 'kempo/server/utils/extensions/scopeCache.js';
import {
  databaseReachable, skipped, install, uninstall, purgeData, makeUser, makeGuest, setConfig, resetConfig, callRoute, asUser, FIXTURE, expect, ok, refused,
  db, kempoProfile, kempoProfileAvatar,
} from './helpers/harness.js';
import { png, jpeg, webp, gif, svg, base64, dataUrl } from './helpers/images.js';
import { setAvatar, clearAvatar, listAvatarProviders, updateProfile, ensureProfile } from '../sdk.js';
import { resolveAvatar, generatedSvg, detectImage, initialOf, hueOf } from '../server/utils/profiles/avatars.js';

/*
  Avatars: the built-in generated and upload providers, providers another extension registers in its kempo-config.json, and the one
  stable address that serves them all.
*/

const BUILDER = `${FIXTURE}:builder`;
const REMOTE = `${FIXTURE}:remote`;
const BROKEN = `${FIXTURE}:broken`;

const row = async id => (await db.select().from(kempoProfile).where(eq(kempoProfile.id, id)))[0];
const upload = async id => (await db.select().from(kempoProfileAvatar).where(eq(kempoProfileAvatar.personId, id)))[0];

const suite = () => ({
  'the providers are the two built in and the ones other extensions declare, and a declaration that cannot be honoured is left out': async ({ pass }) => {
    const providers = ok(await listAvatarProviders(), 'listing');
    const ids = providers.map(provider => provider.id);
    expect(ids.join() === ['generated', 'upload', BUILDER, REMOTE, BROKEN].join(), `expected the two built in and three declared, got ${ids}`);
    expect(providers[0].builtIn === true && providers[2].builtIn === false && providers[2].label === 'Avatar builder', 'labelled, and built in or not');
    expect(!ids.includes(`${FIXTURE}:escape`) && !ids.includes(`${FIXTURE}:no module`), 'a module that leaves the package, and one with no module, are left out');
    expect(!JSON.stringify(providers).includes('builder.js') && !JSON.stringify(providers).includes('node_modules'), 'where a module lives is not told to the browser');
    pass('providers');
  },

  'the generated avatar is deterministic, drawn from the name, and safe to put in a page': async ({ pass }) => {
    expect(generatedSvg({ id: 'a', name: 'Sam' }) === generatedSvg({ id: 'a', name: 'Sam' }), 'the same person, the same picture');
    expect(generatedSvg({ id: 'a', name: 'Sam' }) !== generatedSvg({ id: 'b', name: 'Sam' }), 'another person, another colour');
    expect(hueOf('a') >= 0 && hueOf('a') < 360, 'a hue');
    expect(initialOf('sam') === 'S' && initialOf('  élan') === 'É' && initialOf('42 things') === '4' && initialOf('日本') === '日', 'the first letter or digit, in capitals');
    expect(initialOf('') === '?' && initialOf('!!!') === '?' && initialOf(null) === '?', 'a question mark when there is none');

    const hostile = generatedSvg({ id: 'x', name: '<script>alert(1)</script>' });
    expect(!hostile.includes('<script') && hostile.includes('>S<'), 'the name is never put in the image as markup, only its first letter');
    expect(generatedSvg({ id: 'x', name: '<' }).includes('?'), 'a symbol is a question mark');
    expect(generatedSvg({ id: 'x', name: '&' }).includes('?') && !generatedSvg({ id: 'x', name: '&' }).includes('&amp;amp'), 'and nothing is escaped twice');

    const ann = await makeUser('ann', { name: 'Ann' });
    const served = await resolveAvatar({ personId: ann.id });
    expect(served.contentType.startsWith('image/svg+xml') && served.body.includes('>A<') && served.etag.startsWith('"'), 'a person with nothing chosen gets it, with an etag');
    const stranger = await resolveAvatar({ personId: 'no-such-person' });
    expect(stranger.body.includes('>?<'), 'and so does an id nobody has: the same kind of picture, nothing revealed');
    const guest = await makeGuest();
    expect((await resolveAvatar({ personId: guest.id })).body.includes('>G<'), 'a guest is a G');
    pass('generated');
  },

  'image bytes decide what a picture is: png, jpeg and webp, never what the request claims': async ({ pass }) => {
    expect(detectImage(png()) === 'image/png' && detectImage(jpeg()) === 'image/jpeg' && detectImage(webp()) === 'image/webp', 'the three');
    expect(detectImage(gif()) === null && detectImage(svg()) === null && detectImage(Buffer.from('plain text')) === null && detectImage(Buffer.alloc(0)) === null, 'nothing else');
    expect(detectImage(Buffer.from('RIFF....WAVE')) === null, 'a RIFF file that is not webp');
    expect(detectImage(Buffer.from([0x89, 0x50])) === null, 'a truncated header');
    pass('detect');
  },

  'uploading a picture: checked by its bytes, its size and its encoding, and kept once per person': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');

    const done = ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png(100)) }), 'a png');
    expect(done.provider === 'upload' && done.version === 1, 'chosen');
    const saved = await upload(ann.id);
    expect(saved.contentType === 'image/png' && Buffer.from(saved.bytes, 'base64').length === 100, 'kept as it was sent, with the type its bytes say');
    expect((await row(ann.id)).avatar.provider === 'upload' && (await row(ann.id)).avatarVersion === 1, 'and the profile says so');

    // The same bytes under a different claim are what they are
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: dataUrl(jpeg(80), 'image/png') }), 'a jpeg that says it is a png');
    expect((await upload(ann.id)).contentType === 'image/jpeg' && (await upload(ann.id)).version === 2, 'is a jpeg, and replaces the picture');
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: { image: base64(webp()) } }), 'webp as { image }');
    expect((await upload(ann.id)).contentType === 'image/webp', 'a webp');
    expect((await db.select().from(kempoProfileAvatar)).length === 1, 'one picture per person');

    // Refusals, each leaving the picture as it was
    const before = (await upload(ann.id)).bytes;
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(svg()) }), 400, 'an svg, which can carry script');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: dataUrl(svg(), 'image/png') }), 400, 'an svg that says it is a png');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(gif()) }), 400, 'a gif');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(Buffer.from('not an image at all')) }), 400, 'text');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: 'not base64 !!' }), 400, 'bad base64');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: 'abc' }), 400, 'base64 of the wrong length');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: '' }), 400, 'nothing');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: 42 }), 400, 'a number');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: { image: 7 } }), 400, 'an image that is not text');
    refused(await setAvatar({ personId: ann.id, provider: 'upload' }), 400, 'no data');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png(204801)) }), 413, 'a picture one byte over the limit');
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png(204800)) }), 'exactly at the limit');
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: 'A'.repeat(2000000) }), 413, 'an enormous one, refused before it is decoded');
    expect((await upload(ann.id)).bytes !== before && (await upload(ann.id)).version === 4, 'only the good ones changed it');

    await setConfig('avatar_max_bytes', 1000);
    refused(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png(1001)) }), 413, 'over a limit the site lowered');
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png(1000)) }), 'at the lowered limit');
    await resetConfig();

    refused(await setAvatar({ personId: ann.id, provider: 'nobody:nothing', data: {} }), 400, 'a provider that does not exist');
    refused(await setAvatar({ personId: ann.id, provider: '', data: {} }), 400, 'no provider');
    refused(await setAvatar({ personId: '', provider: 'upload', data: base64(png()) }), 400, 'no person');
    refused(await setAvatar({ personId: 'no-such-user', provider: 'upload', data: base64(png()) }), 404, 'a person who does not exist');
    pass('upload');
  },

  'a picture is served from its one address with the right type, an etag and a day of cache, and clearing it goes back to the generated one': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Ann' });
    const original = png(300);
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(original) }), 'uploading');

    const served = await resolveAvatar({ personId: ann.id });
    expect(served.contentType === 'image/png' && Buffer.compare(served.body, original) === 0, 'the bytes that went in come out');

    const reply = await callRoute('avatars/[personId]/GET.js', { params: { personId: ann.id } });
    expect(reply.status === 200 && reply.headers['content-type'] === 'image/png' && Buffer.compare(reply.body, original) === 0, 'the route sends them');
    expect(/public, max-age=86400/.test(reply.headers['cache-control']) && reply.headers.etag === served.etag, 'cached for a day, with the etag');
    expect(reply.headers['x-content-type-options'] === 'nosniff' && /default-src 'none'/.test(reply.headers['content-security-policy']), 'and sent so a browser will not run it');

    const again = await callRoute('avatars/[personId]/GET.js', { params: { personId: ann.id } });
    expect(again.headers.etag === reply.headers.etag, 'the etag is stable');
    const notModified = await (async () => {
      const module = await import(new URL('../public/api/avatars/[personId]/GET.js', import.meta.url).href);
      const { fakeRequest, fakeResponse } = await import('./helpers/harness.js');
      const request = fakeRequest({ params: { personId: ann.id } });
      request.headers = { 'if-none-match': reply.headers.etag };
      const response = fakeResponse();
      await module.default(request, response);
      return response;
    })();
    expect(notModified.statusCode === 304 && notModified.body === undefined, 'a browser that has it is told 304');

    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(jpeg(300)) }), 'a new one');
    expect((await callRoute('avatars/[personId]/GET.js', { params: { personId: ann.id } })).headers.etag !== reply.headers.etag, 'a new picture is a new etag');

    // The person's id may be encoded in the address
    const guest = await makeGuest();
    const encoded = await callRoute('avatars/[personId]/GET.js', { params: { personId: encodeURIComponent(guest.id) } });
    expect(encoded.status === 200 && encoded.headers['content-type'].startsWith('image/svg+xml'), 'a guest id with its colon encoded');
    const unknown = await callRoute('avatars/[personId]/GET.js', { params: { personId: 'no-such-person' } });
    expect(unknown.status === 200 && unknown.headers['content-type'].startsWith('image/svg+xml'), 'an id nobody has still answers 200 with a picture, so existence is not revealed');
    expect((await callRoute('avatars/[personId]/GET.js', { params: { personId: '' } })).status === 404, 'no id is a 404');
    expect((await callRoute('avatars/[personId]/GET.js', { params: { personId: 'x'.repeat(300) } })).status === 404, 'an absurd id too');

    // Back to generated
    const cleared = ok(await clearAvatar({ personId: ann.id }), 'clearing');
    expect(cleared.provider === 'generated', 'it says so');
    expect(!await upload(ann.id) && (await row(ann.id)).avatar === null, 'the upload and the choice are gone');
    expect((await resolveAvatar({ personId: ann.id })).contentType.startsWith('image/svg+xml'), 'and the generated picture is back');
    ok(await setAvatar({ personId: ann.id, provider: 'generated' }), 'choosing the generated provider is clearing');
    refused(await clearAvatar({ personId: 'no-such-user' }), 404, 'clearing for no one');
    pass('serving');
  },

  'an upload with its row missing, or a profile that says upload with no picture, is the generated avatar': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann');
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png()) }), 'uploading');
    await db.delete(kempoProfileAvatar).where(eq(kempoProfileAvatar.personId, ann.id));
    expect((await resolveAvatar({ personId: ann.id })).contentType.startsWith('image/svg+xml'), 'falls back rather than failing');
    pass('missing upload');
  },

  'another extension\'s provider: its data is validated, its image is served, and a failing or missing provider falls back without leaking': async ({ pass }) => {
    await purgeData();
    const ann = await makeUser('ann', { name: 'Ann' });
    ok(await ensureProfile(ann.id), 'a profile');

    refused(await setAvatar({ personId: ann.id, provider: BUILDER, data: { color: 'red' } }), 400, 'data the provider\'s validate refuses');
    refused(await setAvatar({ personId: ann.id, provider: BUILDER }), 400, 'no data');
    const chosen = ok(await setAvatar({ personId: ann.id, provider: BUILDER, data: { color: '#AA00CC', extra: 'dropped' } }), 'good data');
    expect(chosen.provider === BUILDER, 'chosen');
    expect((await row(ann.id)).avatar.provider === BUILDER && (await row(ann.id)).avatar.data.color === '#aa00cc' && !('extra' in (await row(ann.id)).avatar.data), 'what is saved is what validate returned');

    const served = await resolveAvatar({ personId: ann.id });
    expect(served.contentType.startsWith('image/svg+xml') && served.body.includes('#aa00cc') && served.body.includes(`${ann.id} Ann`), 'the provider is told who and what the name is, and its svg is served');
    expect(!await upload(ann.id), 'no upload is kept for it');

    // Switching providers drops the upload
    ok(await setAvatar({ personId: ann.id, provider: 'upload', data: base64(png()) }), 'back to an upload');
    expect(await upload(ann.id), 'kept');
    ok(await setAvatar({ personId: ann.id, provider: BUILDER, data: { color: '#112233' } }), 'and to the builder');
    expect(!await upload(ann.id), 'the upload does not outlive its choice');

    // Too much data
    refused(await setAvatar({ personId: ann.id, provider: REMOTE, data: { url: 'x'.repeat(30000) } }), 413, 'a provider\'s data over 20 KB');

    // A redirect to the same site or to https is followed; anything else is not
    ok(await setAvatar({ personId: ann.id, provider: REMOTE, data: { url: '/pictures/ann.png' } }), 'a path');
    expect((await resolveAvatar({ personId: ann.id })).redirect === '/pictures/ann.png', 'a path on the site');
    const redirected = await callRoute('avatars/[personId]/GET.js', { params: { personId: ann.id } });
    expect(redirected.status === 302 && redirected.headers.location === '/pictures/ann.png', 'the route redirects to it');
    ok(await setAvatar({ personId: ann.id, provider: REMOTE, data: { url: 'https://cdn.example.com/a.png' } }), 'https');
    expect((await resolveAvatar({ personId: ann.id })).redirect === 'https://cdn.example.com/a.png', 'an https address');
    for(const url of ['javascript:alert(1)', '//evil.example.com/x.png', 'data:text/html,hi', 'ftp://x/y', 'x.png', null]){
      ok(await setAvatar({ personId: ann.id, provider: REMOTE, data: { url } }), `saving ${url}`);
      const result = await resolveAvatar({ personId: ann.id });
      expect(!result.redirect && result.contentType.startsWith('image/svg+xml'), `${url} is never redirected to`);
    }

    // A provider that throws
    ok(await setAvatar({ personId: ann.id, provider: BROKEN, data: {} }), 'the broken one');
    const origin = console.error;
    const logged = [];
    console.error = (...parts) => logged.push(parts.join(' '));
    let fallback;
    try { fallback = await resolveAvatar({ personId: ann.id }); } finally { console.error = origin; }
    expect(fallback.contentType.startsWith('image/svg+xml') && !String(fallback.body).includes('secret'), 'falls back to the generated picture and says nothing of the cause');
    expect(logged.some(line => /secret internal detail/.test(line)), 'which goes to the log');

    // A provider whose extension is gone
    ok(await setAvatar({ personId: ann.id, provider: BUILDER, data: { color: '#445566' } }), 'the builder again');
    expect((await resolveAvatar({ personId: ann.id })).body.includes('#445566'), 'working');
    await uninstallExtension({ name: FIXTURE, purgeData: true });
    invalidateScopeCache();
    const gone = await resolveAvatar({ personId: ann.id });
    expect(gone.contentType.startsWith('image/svg+xml') && !gone.body.includes('#445566'), 'removing the extension takes its provider away, and its people fall back');
    refused(await setAvatar({ personId: ann.id, provider: BUILDER, data: { color: '#445566' } }), 400, 'and it cannot be chosen any more');
    pass('extension providers');
  },

  'guests have no picture, and only signed-in people with profile:edit can change theirs over HTTP': async ({ pass }) => {
    await purgeData();
    const guest = await makeGuest();
    refused(await setAvatar({ personId: guest.id, provider: 'upload', data: base64(png()) }), 403, 'a guest uploading');
    refused(await clearAvatar({ personId: guest.id }), 403, 'a guest clearing');

    const ann = await makeUser('ann');
    const put = await callRoute('me/avatar/PUT.js', { ...asUser(ann), body: { provider: 'upload', data: dataUrl(png(120)) } });
    expect(put.status === 200 && put.body.avatarProvider === 'upload' && /\?v=1$/.test(put.body.avatarUrl), 'the route saves it and answers with the profile and the new address');
    const short = await callRoute('me/avatar/PUT.js', { ...asUser(ann), body: { image: base64(jpeg(50)) } });
    expect(short.status === 200 && short.body.avatarProvider === 'upload', 'an { image } body needs no provider');
    expect((await callRoute('me/avatar/PUT.js', { ...asUser(ann), body: { provider: 'upload', data: base64(svg()) } })).status === 400, 'a bad picture is a 400');
    expect((await callRoute('me/avatar/PUT.js', { ...asUser(ann), body: null })).status === 400, 'no body is a 400');
    const cleared = await callRoute('me/avatar/DELETE.js', asUser(ann));
    expect(cleared.status === 200 && cleared.body.avatarProvider === 'generated', 'DELETE goes back to the generated picture');
    pass('http');
  },
});

export default databaseReachable
  ? {
    'setup: install kempo-profiles and a test avatar provider': async ({ pass }) => {
      await install();
      pass('installed');
    },
    ...suite(),
    'cleanup: remove everything the suite created': async ({ pass }) => {
      await uninstall();
      pass('removed');
    },
  }
  : skipped('avatars');

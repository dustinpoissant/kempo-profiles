import { createHash } from 'crypto';
import { join, resolve, sep } from 'path';
import { pathToFileURL } from 'url';
import { isGuestId } from 'kempo/server/sdk.js';
import { getEnabledExtensions } from 'kempo/server/utils/extensions/scopeCache.js';
import { readConfig } from './settings.js';
import { sql, findProfile, updateProfileRow, findUpload, putUpload, deleteUpload, findAccountNames, kempoProfile } from './store.js';
import { ensureUserProfile } from './ensure.js';
import { displayNameOf } from './cards.js';
import { notify } from './hooks.js';

/*
  Avatars.

  An avatar provider turns a person's saved avatar data into an image. Two are built in:

    generated   the default: a deterministic SVG from the person id (the initial of their name on a colour from the id). No storage.
    upload      a picture the person uploaded: png, jpeg or webp, kept in kempoProfileAvatar.

  Any other extension registers providers in its own kempo-config.json (see docs/integration.md):

    "profiles": { "avatarProviders": [ { "name": "builder", "label": "Avatar builder", "module": "./avatar.js" } ] }

  They are read from the extension table the way kempo-game reads game types, so nothing loads at startup and disabling the extension
  takes its providers away (a person who chose one falls back to the generated avatar). A provider's id is `<extension>:<name>`.
*/

export const GENERATED = 'generated';
export const UPLOAD = 'upload';

const BUILT_IN = [
  { id: GENERATED, label: 'Generated', builtIn: true },
  { id: UPLOAD, label: 'Uploaded picture', builtIn: true },
];

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const REPORTED = Symbol.for('kempo.profiles.reportedProviders');
if(!globalThis[REPORTED]) globalThis[REPORTED] = new Set();

const report = (message) => {
  if(globalThis[REPORTED].has(message)) return;
  globalThis[REPORTED].add(message);
  console.warn(`[kempo-profiles] ${message}`);
};

const modulePath = (extension, relative) => {
  if(typeof relative !== 'string' || !relative.startsWith('./')) return null;
  const root = join(process.cwd(), 'node_modules', extension);
  const full = resolve(root, relative);
  return full.startsWith(root + sep) ? full : null;
};

const normalise = (extension, raw) => {
  if(!raw || typeof raw.name !== 'string' || !NAME_PATTERN.test(raw.name)){
    report(`${extension} declares an avatar provider with no valid name`);
    return null;
  }
  const id = `${extension}:${raw.name}`;
  const path = modulePath(extension, raw.module);
  if(!path){
    report(`${id} was left out: "module" must be a path inside the package that starts with ./`);
    return null;
  }
  return { id, extension, name: raw.name, label: typeof raw.label === 'string' && raw.label ? raw.label : raw.name, modulePath: path, builtIn: false };
};

const extensionProviders = async () => {
  const providers = [];
  for(const extension of await getEnabledExtensions()){
    const declared = extension.kempo?.profiles?.avatarProviders;
    if(!Array.isArray(declared)) continue;
    for(const raw of declared){
      const provider = normalise(extension.name, raw);
      if(provider) providers.push(provider);
    }
  }
  return providers;
};

export const allProviders = async () => [...BUILT_IN, ...await extensionProviders()];

export const getProvider = async id => (typeof id === 'string' ? (await allProviders()).find(provider => provider.id === id) || null : null);

/* What the browser needs to offer a choice: the id and a label, nothing about where the module is. */
export const listAvatarProviders = async () => [null, (await allProviders()).map(({ id, label, builtIn }) => ({ id, label, builtIn }))];

/*
  Provider modules are loaded once and kept. Throws when the file cannot be imported, so a broken provider is told from a missing one.
*/
const MODULES = Symbol.for('kempo.profiles.avatarModules');
if(!globalThis[MODULES]) globalThis[MODULES] = new Map();

export const clearAvatarModuleCache = () => globalThis[MODULES].clear();

const loadModule = async (provider) => {
  const cache = globalThis[MODULES];
  if(cache.has(provider.modulePath)) return cache.get(provider.modulePath);
  const loaded = await import(pathToFileURL(provider.modulePath).href);
  const module = loaded.default && typeof loaded.default === 'object' ? { ...loaded, ...loaded.default } : loaded;
  cache.set(provider.modulePath, module);
  return module;
};

/*
  The generated avatar
*/

const escapeXml = text => text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));

export const initialOf = (name) => {
  const match = typeof name === 'string' ? name.match(/[\p{L}\p{N}]/u) : null;
  return match ? match[0].toUpperCase() : '?';
};

export const hueOf = id => createHash('sha256').update(String(id)).digest().readUInt16BE(0) % 360;

export const generatedSvg = ({ id, name }) => (
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">`
  + `<rect width="128" height="128" fill="hsl(${hueOf(id)} 55% 40%)"/>`
  + `<text x="64" y="64" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="64" fill="#fff">${escapeXml(initialOf(name))}</text>`
  + `</svg>`
);

/*
  Uploaded pictures. The browser crops to a square and shrinks it; the server does not trust that and checks the bytes: the type is
  what the first bytes say it is (never what the request claims), only png, jpeg and webp are accepted (so no SVG, which can carry
  script), and the size is capped by `avatar_max_bytes`.
*/
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export const detectImage = (bytes) => {
  if(bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if(bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if(bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
};

export const decodeImage = (input, maxBytes) => {
  const text = typeof input === 'string' ? input : (input && typeof input === 'object' && typeof input.image === 'string' ? input.image : null);
  if(text === null) return [{ code: 400, msg: 'Send the picture as base64 text' }, null];

  const body = text.replace(/^data:[^;,]*;base64,/, '').replace(/\s+/g, '');
  if(!body) return [{ code: 400, msg: 'The picture is empty' }, null];
  if(body.length > Math.ceil(maxBytes / 3) * 4 + 4) return [{ code: 413, msg: `The picture is over the ${Math.round(maxBytes / 1024)} KB limit` }, null];
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(body) || body.length % 4 !== 0) return [{ code: 400, msg: 'The picture is not valid base64' }, null];

  const bytes = Buffer.from(body, 'base64');
  if(bytes.length > maxBytes) return [{ code: 413, msg: `The picture is over the ${Math.round(maxBytes / 1024)} KB limit` }, null];

  const contentType = detectImage(bytes);
  if(!contentType) return [{ code: 400, msg: 'The picture must be a PNG, JPEG or WebP image' }, null];
  return [null, { bytes, contentType }];
};

/*
  Choosing
*/

const saved = async (personId, avatar, extra = {}) => {
  const row = await updateProfileRow(personId, { avatar, avatarVersion: sql`${kempoProfile.avatarVersion} + 1`, ...extra });
  await notify('profiles:updated', { personId, changed: ['avatar'] });
  return row;
};

export const clearAvatar = async ({ personId } = {}) => {
  if(!personId) return [{ code: 400, msg: 'A person is required' }, null];
  if(isGuestId(personId)) return [{ code: 403, msg: 'Guests cannot have a picture. Sign in first' }, null];
  const [error] = await ensureUserProfile(personId);
  if(error) return [error, null];

  await deleteUpload(personId);
  const row = await saved(personId, null);
  return [null, { provider: GENERATED, version: row.avatarVersion }];
};

export const setAvatar = async ({ personId, provider, data } = {}) => {
  if(!personId) return [{ code: 400, msg: 'A person is required' }, null];
  if(isGuestId(personId)) return [{ code: 403, msg: 'Guests cannot have a picture. Sign in first' }, null];
  if(typeof provider !== 'string' || !provider) return [{ code: 400, msg: 'Choose an avatar provider' }, null];
  if(provider === GENERATED) return clearAvatar({ personId });

  const chosen = await getProvider(provider);
  if(!chosen) return [{ code: 400, msg: `There is no avatar provider "${provider}"` }, null];

  const [error] = await ensureUserProfile(personId);
  if(error) return [error, null];

  if(provider === UPLOAD){
    const { avatarMaxBytes } = await readConfig();
    const [imageError, image] = decodeImage(data, avatarMaxBytes);
    if(imageError) return [imageError, null];
    await putUpload({ personId, contentType: image.contentType, bytes: image.bytes.toString('base64') });
    const row = await saved(personId, { provider: UPLOAD });
    return [null, { provider: UPLOAD, version: row.avatarVersion }];
  }

  let stored = data ?? null;
  try {
    const module = await loadModule(chosen);
    if(typeof module.validate === 'function'){
      const [validateError, clean] = await module.validate(data);
      if(validateError) return [Number.isInteger(validateError.code) ? validateError : { code: 400, msg: String(validateError.msg || validateError) }, null];
      stored = clean ?? null;
    }
  } catch(failure) {
    console.error(`[kempo-profiles] avatar provider ${provider} failed to validate: ${failure?.message || failure}`);
    return [{ code: 400, msg: 'That avatar could not be used' }, null];
  }
  if(stored !== null && Buffer.byteLength(JSON.stringify(stored)) > 20000) return [{ code: 413, msg: 'That avatar choice is too large' }, null];

  await deleteUpload(personId);
  const row = await saved(personId, { provider, data: stored });
  return [null, { provider, version: row.avatarVersion }];
};

/*
  Serving
*/

const etagOf = (...parts) => `"${createHash('sha1').update(parts.map(String).join('\u0000')).digest('hex').slice(0, 20)}"`;

/*
  Whatever provider the person chose, the answer is always an image or a redirect to one, and anything that goes wrong (the provider is
  gone, throws, or answers nonsense) is the generated avatar. It never says more than the image.
*/
export const resolveAvatar = async ({ personId }) => {
  const config = await readConfig();
  const row = await findProfile(personId);
  const guest = isGuestId(personId);
  const accountName = !guest && !row?.displayName ? (await findAccountNames([personId])).get(personId) : null;
  const name = guest || row || accountName ? displayNameOf({ id: personId, row, accountName, guestDisplayNames: config.guestDisplayNames }) : '';
  const version = row?.avatarVersion || 0;

  const generated = () => {
    const body = generatedSvg({ id: personId, name });
    return { body, contentType: 'image/svg+xml; charset=utf-8', etag: etagOf('generated', body) };
  };

  const choice = row?.avatar;
  if(!choice || !choice.provider || choice.provider === GENERATED) return generated();

  try {
    if(choice.provider === UPLOAD){
      const upload = await findUpload(personId);
      if(!upload) return generated();
      return { body: Buffer.from(upload.bytes, 'base64'), contentType: upload.contentType, etag: etagOf('upload', upload.version, upload.contentType) };
    }

    const provider = await getProvider(choice.provider);
    if(!provider) return generated();
    const module = await loadModule(provider);
    if(typeof module.resolve !== 'function') return generated();

    const result = await module.resolve({ personId, data: choice.data ?? null, name });
    if(result && typeof result.svg === 'string') return { body: result.svg, contentType: 'image/svg+xml; charset=utf-8', etag: etagOf(provider.id, version, result.svg) };
    if(result && typeof result.redirect === 'string' && /^(https?:\/\/|\/(?!\/))/.test(result.redirect)) return { redirect: result.redirect, etag: etagOf(provider.id, version, result.redirect) };
    if(result && result.image && IMAGE_TYPES.includes(result.contentType)){
      const body = Buffer.isBuffer(result.image) ? result.image : Buffer.from(result.image);
      return { body, contentType: result.contentType, etag: etagOf(provider.id, version, body.length, createHash('sha1').update(body).digest('hex')) };
    }
  } catch(failure) {
    console.error(`[kempo-profiles] avatar provider ${choice.provider} failed: ${failure?.message || failure}`);
  }
  return generated();
};

/*
  What a profile group may be called and how it is set up. Pure functions: nothing here reads the database, so a form can use them as
  you type and every way in (the page, the SDK, another extension) has the same rules.

  "Profile group" is never shortened to "group": kempo's own groups hold permissions and are a different thing.
*/

export const VISIBILITIES = ['public', 'private', 'secret'];
export const JOIN_POLICIES = ['open', 'request', 'invite'];
export const ROLES = ['owner', 'moderator', 'member'];
export const STATUSES = ['member', 'invited', 'requested', 'banned'];

export const NAME_MIN = 3;
export const NAME_MAX = 60;
export const DESCRIPTION_MAX = 1000;
export const SLUG_MIN = 3;
export const SLUG_MAX = 50;

/* The most invitations waiting on an answer in one profile group, so nobody can be sent a flood of them */
export const MAX_PENDING_INVITATIONS = 100;
/* The most requests waiting in one profile group */
export const MAX_PENDING_REQUESTS = 200;

/*
  Addresses a profile group cannot have: they are routes of their own (`/profile/api/profile-groups/mine`) or would read as a page of
  the extension. An id (a UUID) is refused too, so a slug is never mistaken for one.
*/
export const RESERVED_SLUGS = ['mine', 'new', 'create', 'admin', 'api', 'index', 'by-slug', 'search'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FORBIDDEN_CHARACTERS = /\p{C}/u;

export const looksLikeId = value => typeof value === 'string' && UUID.test(value);

export const cleanName = (value) => {
  if(typeof value !== 'string') return [{ code: 400, msg: 'A name is required' }, null];
  const name = value.replace(/\s+/g, ' ').trim();
  if(FORBIDDEN_CHARACTERS.test(name)) return [{ code: 400, msg: 'A name cannot contain control characters' }, null];
  const length = Array.from(name).length;
  if(length < NAME_MIN) return [{ code: 400, msg: `A name needs at least ${NAME_MIN} characters` }, null];
  if(length > NAME_MAX) return [{ code: 400, msg: `A name can be at most ${NAME_MAX} characters` }, null];
  return [null, name];
};

export const cleanDescription = (value) => {
  if(value === null || value === undefined || value === '') return [null, ''];
  if(typeof value !== 'string') return [{ code: 400, msg: 'A description must be text' }, null];
  const description = value.replace(/\r\n?/g, '\n').trim();
  if(FORBIDDEN_CHARACTERS.test(description.replace(/\n/g, ' '))) return [{ code: 400, msg: 'A description cannot contain control characters' }, null];
  if(Array.from(description).length > DESCRIPTION_MAX) return [{ code: 400, msg: `A description can be at most ${DESCRIPTION_MAX} characters` }, null];
  return [null, description];
};

export const cleanVisibility = (value) => (
  VISIBILITIES.includes(value) ? [null, value] : [{ code: 400, msg: `Visibility must be one of: ${VISIBILITIES.join(', ')}` }, null]
);

export const cleanJoinPolicy = (value) => (
  JOIN_POLICIES.includes(value) ? [null, value] : [{ code: 400, msg: `Joining must be one of: ${JOIN_POLICIES.join(', ')}` }, null]
);

/* A slug someone typed: lower case letters, numbers and single hyphens, between SLUG_MIN and SLUG_MAX, not reserved, not an id. */
export const validateSlug = (value) => {
  if(typeof value !== 'string') return [{ code: 400, msg: 'An address must be text' }, null];
  const slug = value.trim().toLowerCase();
  if(slug.length < SLUG_MIN) return [{ code: 400, msg: `An address needs at least ${SLUG_MIN} characters` }, null];
  if(slug.length > SLUG_MAX) return [{ code: 400, msg: `An address can be at most ${SLUG_MAX} characters` }, null];
  if(!SLUG.test(slug)) return [{ code: 400, msg: 'An address can use only letters, numbers and single hyphens, and cannot start or end with one' }, null];
  if(RESERVED_SLUGS.includes(slug) || looksLikeId(slug)) return [{ code: 400, msg: 'That address is not available' }, null];
  return [null, slug];
};

/*
  The address made from a name: accents dropped, anything that is not a letter or number becomes a hyphen. A name with nothing usable
  in it (all symbols, or a script this cannot spell) becomes `profile-group`; the caller makes it unique by adding -2, -3 and so on.
*/
export const slugFromName = (name) => {
  const base = String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX - 6)
    .replace(/-+$/g, '');
  const slug = base.length >= SLUG_MIN ? base : (base ? `${base}-profile-group` : 'profile-group');
  return RESERVED_SLUGS.includes(slug) ? `${slug}-profile-group` : slug;
};

/* `base`, then `base-2`, `base-3` ... staying inside the length limit */
export const slugAttempt = (base, attempt) => (attempt <= 1 ? base : `${base}-${attempt}`.slice(0, SLUG_MAX));

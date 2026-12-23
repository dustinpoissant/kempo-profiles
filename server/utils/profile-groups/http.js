import { requireAccount } from '../profiles/gate.js';
import { send } from '../profiles/http.js';
import { decodeParam } from '../profiles/params.js';

/*
  The HTTP layer's whole job: say who is asking (a signed-in person: a guest is 403, nobody 401), hand the request's fields to the SDK
  function that does the work, and turn its [error, data] into a response. Whether the person may is decided in the SDK, where both the
  site permission and the role in the profile group are checked, so a route cannot forget one.

  `ref` in a path is a profile group's id or its address (a slug), either works.
*/

const wholeNumber = (value) => {
  if(value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : undefined;
};

export const handle = (work, { success = 200 } = {}) => async (request, response) => {
  const [error, session] = await requireAccount(request);
  if(error) return send(response, [error, null]);

  const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
  const query = request.query || {};
  const input = {
    actor: session.user.id,
    ref: decodeParam(request.params?.ref),
    userId: decodeParam(request.params?.userId),
    body,
    query,
    limit: wholeNumber(query.limit),
    offset: wholeNumber(query.offset),
  };
  return send(response, await work(input), success);
};

/* Wraps data in a named key: [error, { name: data }] */
export const named = (name, [error, data]) => (error ? [error, null] : [null, { [name]: data }]);

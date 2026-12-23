import { triggerHook } from 'kempo/server/sdk.js';

/*
  Events other extensions listen for. A handler's failure never breaks the action that fired it: the person's change has already
  happened by the time anyone is told.
*/
export const notify = async (event, data) => {
  try {
    await triggerHook(event, data);
  } catch(error) {
    console.error(`[kempo-profiles] a ${event} hook failed: ${error?.message || error}`);
  }
};

/*
  A guard hook throws { code, msg } to refuse. Anything else it throws is a bug in that hook and must not leak: the person is told
  they were refused, and the cause goes to the log. Returns null to go ahead, or the { code, msg } that refused.
*/
export const guard = async (event, data) => {
  try {
    await triggerHook(event, data, { bail: true });
    return null;
  } catch(error) {
    if(Number.isInteger(error?.code) && error.code >= 400 && error.code < 600 && typeof error.msg === 'string'){
      return { code: error.code, msg: error.msg };
    }
    console.error(`[kempo-profiles] ${event} failed: ${error?.message || error}`);
    return { code: 403, msg: 'You cannot do that right now' };
  }
};

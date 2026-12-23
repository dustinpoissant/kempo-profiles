import { db, findGroupById, findMember, countByStatus, countJoined, countOwned, lockGroup, lockUser } from './store.js';
import { NOT_FOUND } from './access.js';

/*
  How a change to a profile group's people is made so it stays true when many people ask at once.

    1. READ    the profile group, the actor's row, the target's row and the counts the rules need
    2. DECIDE  a pure function of what was read: it returns [error, plan]. This is the answer a person is given, with the right
               404 or 403 and the right words, before anything is locked.
    3. GUARD   (optional) a hook that may refuse. It runs outside any transaction: a hook goes to the database, and a call to the
               database made while a transaction is open on the in-process database waits for it forever.
    4. WRITE   in one transaction: lock the profile group (and the people it counts), READ AGAIN, DECIDE AGAIN, and only then change
               rows. Two people asking for the last seat both pass step 2; one of them fails step 4's decision.

  The profile group row is always locked before a person's row, so two changes can never wait on each other.
*/

export const loadState = async (exec, { profileGroupId, actor, targetId = null }) => {
  const profileGroup = await findGroupById(profileGroupId, exec);
  if(!profileGroup) return { profileGroup: null };
  const targetIsActor = targetId === actor;
  const actorRow = await findMember(profileGroup.id, actor, exec);
  const targetRow = targetId ? (targetIsActor ? actorRow : await findMember(profileGroup.id, targetId, exec)) : null;
  return {
    profileGroup,
    actorRow,
    targetRow,
    targetId,
    memberCount: await countByStatus(profileGroup.id, 'member', exec),
    pendingInvitations: await countByStatus(profileGroup.id, 'invited', exec),
    pendingRequests: await countByStatus(profileGroup.id, 'requested', exec),
    targetJoined: targetId ? await countJoined(targetId, exec) : 0,
    targetOwned: targetId ? await countOwned(targetId, exec) : 0,
  };
};

/* Reads and decides, changing nothing: the answer to give before any slow work (looking a person up, asking a hook) */
export const peek = async ({ profileGroupId, actor, targetId = null, decide }) => {
  const state = await loadState(db, { profileGroupId, actor, targetId });
  const [error, plan] = decide(state);
  return error ? [error, null] : [null, { state, plan }];
};

export const mutate = async ({ profileGroupId, actor, targetId = null, decide, apply, guard = null, lockUsers = [] }) => {
  const first = await loadState(db, { profileGroupId, actor, targetId });
  const [error] = decide(first);
  if(error) return [error, null];

  if(guard){
    const refusal = await guard(first);
    if(refusal) return [refusal, null];
  }

  return db.transaction(async (tx) => {
    if(!await lockGroup(profileGroupId, tx)) return [NOT_FOUND, null];
    for(const id of [...new Set(lockUsers.filter(Boolean))].sort()) await lockUser(id, tx);

    const state = await loadState(tx, { profileGroupId, actor, targetId });
    const [refused, plan] = decide(state);
    if(refused) return [refused, null];
    return [null, await apply(tx, state, plan)];
  });
};

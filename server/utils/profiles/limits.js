/*
  Counting things a person does in a minute, in memory, so each server process counts its own. There is one set of counts for each
  named bucket, and a key (a person, or for a visitor who cannot be told apart, one shared key) inside it.

  A site's real limit across several processes is therefore up to the number of processes times the setting. That is the price of
  needing no database write for every keystroke in a search box.
*/

const MINUTE = 60000;
const buckets = new Map();

/* A bucket that has grown past this many keys is swept of the keys that have been quiet for a minute. */
const SWEEP_AT = 5000;

export const resetLimits = () => buckets.clear();

/* True if this key has already done `perMinute` in the last minute (and does not count this one). 0 is unlimited. */
export const overLimit = (bucket, key, perMinute) => {
  if(!perMinute) return false;
  const now = Date.now();
  const counts = buckets.get(bucket) || buckets.set(bucket, new Map()).get(bucket);

  if(counts.size > SWEEP_AT){
    for(const [other, times] of counts) if(!times.some(time => now - time < MINUTE)) counts.delete(other);
  }

  const recent = (counts.get(key) || []).filter(time => now - time < MINUTE);
  if(recent.length >= perMinute){
    counts.set(key, recent);
    return true;
  }
  recent.push(now);
  counts.set(key, recent);
  return false;
};

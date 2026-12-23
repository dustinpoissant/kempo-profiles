/*
  A path parameter as the person's id or username. A person id has no percent sign in it, so a value that has one was encoded (a guest
  id has a colon) and is decoded; a value that cannot be decoded is used as it is and will simply not be found.
*/
export const decodeParam = (value) => {
  if(typeof value !== 'string') return '';
  if(!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

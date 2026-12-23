/* A provider that draws an SVG from what was saved (a colour) and the name it is given. */
export const validate = (data) => {
  if(!data || typeof data.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(data.color)) return [{ code: 400, msg: 'A colour like #aa00cc is needed' }, null];
  return [null, { color: data.color.toLowerCase() }];
};

export const resolve = ({ personId, data, name }) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${data.color}"/><title>${personId} ${name}</title></svg>`,
});

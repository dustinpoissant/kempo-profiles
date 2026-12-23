import { resolveAvatar } from '../../../../server/utils/profiles/avatars.js';
import { decodeParam } from '../../../../server/utils/profiles/params.js';

/*
  The one stable address of everybody's picture: /profile/api/avatars/<person id>. `?v=` only busts caches. It answers with whatever the
  person's avatar provider makes, or the generated picture when there is none or the provider fails, and never says more than the
  image: no login is needed (a card is for anyone), and an unknown id and a hidden person get the same plain picture as a real one.

  Cached for a day with an ETag. A picture cannot run script: SVG (the generated one, or a provider's) is sent with a policy that
  forbids it, and an uploaded picture is a raster image whose bytes were checked.
*/
export default async (request, response) => {
  const personId = decodeParam(request.params?.personId);
  if(!personId || personId.length > 200){
    response.status(404).json({ error: 'Not found' });
    return;
  }

  const avatar = await resolveAvatar({ personId });

  response.set({
    'Cache-Control': 'public, max-age=86400',
    ETag: avatar.etag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });

  if(request.headers?.['if-none-match'] === avatar.etag){
    response.status(304).end();
    return;
  }
  if(avatar.redirect){
    response.redirect(avatar.redirect, 302);
    return;
  }
  response.set('Content-Type', avatar.contentType);
  response.status(200).end(avatar.body);
};

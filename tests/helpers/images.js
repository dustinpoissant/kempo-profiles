/*
  Images for tests. The server decides what a file is from its first bytes, so these are the real signatures followed by filler: they
  are not pictures a browser could draw, and do not need to be.
*/

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

const pad = (head, size) => Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 7)]);

export const png = (size = 64) => pad(PNG, size);
export const jpeg = (size = 64) => pad(JPEG, size);
export const webp = (size = 64) => pad(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]), size);
export const gif = (size = 64) => pad(Buffer.from('GIF89a'), size);
export const svg = () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

export const base64 = buffer => buffer.toString('base64');
export const dataUrl = (buffer, type = 'image/png') => `data:${type};base64,${buffer.toString('base64')}`;

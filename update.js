import install from './install.js';

/* Updating is the same job as installing: make sure everything is in place and leave what exists alone. */
export default async () => {
  await install();
};

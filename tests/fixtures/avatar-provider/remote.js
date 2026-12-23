/* Redirects. One person's data is a path that is allowed, another's is something that is not. */
export const resolve = ({ data }) => ({ redirect: data?.url });

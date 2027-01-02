// Which page is at an address.

export const BASE = "/plume";

/**
 * The name of the page at `path` and what its address has in it, or null without one. `routes` has
 * patterns such as `/thread/:id` with names.
 */
export function match(routes, path) {
  if (path !== BASE && !path.startsWith(`${BASE}/`)) return null;
  const parts = path.slice(BASE.length).split("/").filter(Boolean);
  for (const [pattern, name] of Object.entries(routes)) {
    const wanted = pattern.split("/").filter(Boolean);
    if (wanted.length !== parts.length) continue;
    const params = {};
    const fits = wanted.every((part, i) => {
      if (!part.startsWith(":")) return part === parts[i];
      params[part.slice(1)] = decode(parts[i]);
      return true;
    });
    if (fits) return { name, params };
  }
  return null;
}

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Where to go after signing in: `next` if that is a page of plume, or else `otherwise`. */
export function safeNext(next, otherwise) {
  if (!next) return otherwise;
  let url;
  try {
    url = new URL(next, "https://plume.invalid");
  } catch {
    return otherwise;
  }
  const here = url.origin === "https://plume.invalid";
  const ours = url.pathname === BASE || url.pathname.startsWith(`${BASE}/`);
  return here && ours ? url.pathname + url.search : otherwise;
}

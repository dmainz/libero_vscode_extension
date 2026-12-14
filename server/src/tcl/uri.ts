/** A file: URI's path (Windows drive letters included); other schemes give the URI unchanged. */
export function uriToPath(uri: string): string {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(uri.replace(/[?#].*$/, ""));
  if (!m) {
    return uri;
  }
  const p = decodeURIComponent(m[1]!);
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
}

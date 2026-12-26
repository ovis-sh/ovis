export function fileUriPath(uri: string): string | null {
  // Codex emits `sandbox:/mnt/data/...` links for local deliverables; treat a
  // single-slash `sandbox:/...` URI identically to `file:///...` under the same
  // control-character and network-share guards.
  const normalized = /^sandbox:\/(?!\/)/i.test(uri)
    ? `file://${uri.slice("sandbox:".length)}`
    : uri;
  // a control character belongs to no path, and URL drops a trailing one before it can be seen
  if (!/^file:\/\/\//i.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) return null;
  try {
    const url = new URL(normalized);
    if (url.host || url.search || url.hash) return null;
    const path = decodeURIComponent(url.pathname);
    // two separators in front name a network share on a Windows PC, however the second was written
    if (/[\u0000-\u001f\u007f]/.test(path) || /^[\\/]{2}/.test(path)) return null;
    // `/C:/Users/me/a.md` is how a URI writes a Windows drive path
    return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

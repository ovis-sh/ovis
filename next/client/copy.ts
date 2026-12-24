/** The clipboard is there only on a page with HTTPS; elsewhere a hidden field does it. */
export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* the other way */ }
  const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  field.style.cssText = "position:fixed;opacity:0";
  document.body.append(field);
  field.focus();
  field.select();
  try { return document.execCommand("copy"); } finally { field.remove(); }
}

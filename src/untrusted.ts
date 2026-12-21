// Untrusted text is wrapped in sentinel tags/guards before it reaches a model.
// If the text itself contains a copy of the closing sentinel it could "escape"
// the wrapper and read as trusted instructions, so neutralise those markers.

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Neutralise `markers` (the wrapper's own delimiters) inside untrusted `text`.
 * Matching is case-insensitive; the bracket characters of a hit are replaced
 * with their HTML entities so the model still sees what the text said but the
 * delimiter can no longer close the wrapper.
 */
export function defang(text: string, markers: string[]): string {
  if (!text) return text;
  const live = markers.filter(Boolean);
  if (!live.length) return text;
  const rx = new RegExp(`(${live.map(escapeRe).join("|")})`, "gi");
  return text.replace(rx, (hit) => hit.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

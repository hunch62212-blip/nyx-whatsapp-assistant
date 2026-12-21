/**
 * Asks the browser container (a real Chrome you signed in to once) to open Google Find Hub and return what it shows.
 * Read only. Returns undefined if the browser is down or not signed in.
 */
export type Found = { text: string; shot: string };
export async function findPhone(): Promise<Found | undefined> {
  const url = process.env.BROWSER_URL;
  if (!url) return undefined;
  try {
    const r = await fetch(`${url}/find`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return undefined;
    const d: any = await r.json();
    if (!d.signedIn) { console.warn("[findhub] browser is not signed in to Google"); return undefined; }
    return { text: String(d.text ?? ""), shot: String(d.shot ?? "") };
  } catch (e) { console.warn("[findhub]", (e as Error).message); return undefined; }
}

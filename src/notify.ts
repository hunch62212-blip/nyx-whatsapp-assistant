export type PushResult = { ok: true; id?: string } | { ok: false; error: string };

export const ntfyConfigured = (): boolean => Boolean(process.env.NTFY_TOPIC?.trim());

export function buildNtfyRequest(
  topic: string,
  title: string,
  body: string,
  opts?: { priority?: number; tags?: string[]; click?: string; baseUrl?: string; token?: string },
): { url: string; init: RequestInit } {
  const base = (opts?.baseUrl ?? process.env.NTFY_URL ?? "https://ntfy.sh").replace(/\/+$/, "");
  const cleanTopic = encodeURIComponent(topic.trim());
  const url = `${base}/${cleanTopic}`;
  const headers: Record<string, string> = {
    Title: title.replace(/[\r\n]+/g, " ").trim() || "Nyx",
    Priority: String(opts?.priority ?? 5),
    Tags: (opts?.tags?.length ? opts.tags : ["rotating_light"]).join(","),
  };
  if (opts?.click) headers.Click = opts.click.replace(/[\r\n]+/g, "");
  const token = (opts?.token ?? process.env.NTFY_TOKEN)?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return {
    url,
    init: {
      method: "POST",
      headers,
      body,
    },
  };
}

export async function pushUrgent(
  title: string,
  body: string,
  opts?: { click?: string; tags?: string[] },
): Promise<PushResult> {
  const topic = process.env.NTFY_TOPIC?.trim();
  if (!topic) return { ok: false, error: "NTFY_TOPIC not set" };
  try {
    const { url, init } = buildNtfyRequest(topic, title, body, opts);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const err = (await res.text().catch(() => "")).slice(0, 200) || `HTTP ${res.status}`;
      console.warn(`[notify] failed: ${err}`);
      return { ok: false, error: err };
    }
    const data: any = await res.json().catch(() => null);
    const id = typeof data?.id === "string" ? data.id : undefined;
    console.log(`[notify] pushed${id ? ` ${id}` : ""}`);
    return { ok: true, id };
  } catch (e) {
    const err = (e as Error).message || String(e);
    console.warn(`[notify] failed: ${err}`);
    return { ok: false, error: err };
  }
}

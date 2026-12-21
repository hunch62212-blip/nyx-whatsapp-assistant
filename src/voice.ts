import { spawn } from "node:child_process";

/** Text to speech with Gemini, converted to a WhatsApp voice note (ogg/opus) with ffmpeg. */
const TTS_MODEL = () => process.env.TTS_MODEL ?? "gemini-3.8-flash-lite-tts";

export async function speak(text: string): Promise<Buffer | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !text.trim()) return null;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL()}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: text.slice(0, 900) }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.TTS_VOICE ?? "Kore" } } } },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) { console.error("[tts]", res.status, (await res.text()).slice(0, 150)); return null; }
    const part = ((await res.json()) as any).candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
    if (!part?.data) return null;
    const raw = Buffer.from(part.data, "base64");
    const input = /l16|pcm/i.test(part.mimeType ?? "") ? ["-f", "s16le", "-ar", "24000", "-ac", "1"] : [];
    return await new Promise<Buffer | null>((resolve) => {
      const ff = spawn("ffmpeg", ["-loglevel", "error", ...input, "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-f", "ogg", "pipe:1"]);
      const out: Buffer[] = [];
      ff.stdout.on("data", (c) => out.push(c));
      ff.on("error", () => resolve(null));
      ff.on("close", (code) => resolve(code === 0 && out.length ? Buffer.concat(out) : null));
      ff.stdin.on("error", () => {});
      ff.stdin.end(raw);
    });
  } catch (e) { console.error("[tts] failed", (e as Error).message); return null; }
}

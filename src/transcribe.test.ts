import assert from "node:assert/strict";
import { test } from "node:test";
import { isStop, stripWake, transcribe } from "./transcribe.js";

test("the wake phrase is removed, the request is kept", () => {
  assert.equal(stripWake("Hey Nyx, what's the weather?"), "what's the weather?");
  assert.equal(stripWake("hey nix. turn off the lights"), "turn off the lights");
  assert.equal(stripWake("Hey, Nick's, stop"), "stop");
  assert.equal(stripWake("Hey Nyx."), "");
  assert.equal(stripWake("Hanex, hey Nyx, call dad"), "call dad");
  assert.ok(isStop("Stop.") && !isStop("stop the music"));
  assert.equal(stripWake("What did Nick say?"), "What did Nick say?");
  assert.equal(stripWake("Hey, text mom"), "Hey, text mom");
  assert.equal(stripWake("A nice day tomorrow?"), "A nice day tomorrow?");
});

test("falls back to Gemini when Groq fails, and drops Whisper's phantom text", async () => {
  const realFetch = globalThis.fetch;
  const old = { g: process.env.GROQ_API_KEY, m: process.env.GEMINI_API_KEY };
  process.env.GROQ_API_KEY = "x"; process.env.GEMINI_API_KEY = "y";
  try {
    globalThis.fetch = (async (u: any) => String(u).includes("groq")
      ? new Response("{}", { status: 500 })
      : Response.json({ candidates: [{ content: { parts: [{ text: "Hey Nyx, call mom\n" }] } }] })) as any;
    assert.equal(await transcribe(Buffer.alloc(44)), "call mom");
    globalThis.fetch = (async () => Response.json({ text: " Thank you." })) as any;
    assert.equal(await transcribe(Buffer.alloc(44)), "");
    globalThis.fetch = (async () => new Response("{}", { status: 500 })) as any;
    await assert.rejects(transcribe(Buffer.alloc(44)), /speech to text failed/);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of [["GROQ_API_KEY", old.g], ["GEMINI_API_KEY", old.m]] as const) v === undefined ? delete process.env[k] : process.env[k] = v;
  }
});

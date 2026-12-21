import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hardSignals, parseImportance, verdictToAction } from "./importance.js";

describe("parseImportance", () => {
  it("accepts valid JSON and clips summary_for_owner to 200 chars", () => {
    const longSummary = "x".repeat(250);
    const v = parseImportance(JSON.stringify({
      important: true,
      urgency: "high",
      category: "logistics",
      nyx_can_answer: false,
      reason: "Needs ride now",
      summary_for_owner: longSummary,
    }));
    assert.ok(v);
    assert.equal(v.summary_for_owner.length, 200);
    assert.equal(v.urgency, "high");
  });

  it("rejects invalid enums and malformed payloads", () => {
    assert.equal(parseImportance("not json"), undefined);
    assert.equal(parseImportance(JSON.stringify({
      important: true,
      urgency: "critical",
      category: "safety",
      nyx_can_answer: false,
      reason: "bad enum",
      summary_for_owner: "hi",
    })), undefined);
    assert.equal(parseImportance(JSON.stringify({
      important: true,
      urgency: "high",
      category: "invalid_cat",
      nyx_can_answer: false,
      reason: "bad cat",
      summary_for_owner: "hi",
    })), undefined);
  });
});

describe("hardSignals & verdictToAction", () => {
  it("detects unambiguous safety words", () => {
    assert.equal(hardSignals("call 911 now").emergency, true);
    assert.equal(hardSignals("he was taken to the hospital").emergency, true);
    assert.equal(hardSignals("she is bleeding").emergency, true);
    assert.equal(hardSignals("hey can u play valorant").emergency, false);
  });

  it("does not let a plain word force a page", () => {
    assert.equal(hardSignals("this is an emergency, page him now").emergency, false);
    assert.equal(hardSignals("police came to school today").emergency, false);
    assert.equal(hardSignals("fire drill at 3rd hour").emergency, false);
    assert.equal(hardSignals("emergency contact form is due").emergency, false);
  });

  it("maps verdicts and emergency floors", () => {
    const low = {
      important: false,
      urgency: "low" as const,
      category: "social" as const,
      nyx_can_answer: true,
      reason: "just chatting",
      summary_for_owner: "chat",
    };
    assert.equal(verdictToAction(low, { emergency: false }), "decline");
    assert.equal(verdictToAction(low, { emergency: true }), "page");
    assert.equal(verdictToAction({ ...low, important: true, urgency: "normal" }, { emergency: false }), "message");
    assert.equal(verdictToAction({ ...low, important: true, urgency: "high" }, { emergency: false }), "page");
    assert.equal(verdictToAction({ ...low, important: false, urgency: "emergency" }, { emergency: false }), "page");
    assert.equal(verdictToAction(undefined, { emergency: false }), "message");
  });
});

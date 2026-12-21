import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { finalMailAction, parseMailVerdict, prefilterEmail, type MailMeta, type MailVerdict } from "./email.js";

const mkMail = (over: Partial<MailMeta> = {}): MailMeta => ({
  uid: 1,
  messageId: "<1@test>",
  from: "Sender <sender@example.com>",
  fromDomain: "example.com",
  subject: "Hello",
  date: Date.now(),
  listUnsubscribe: false,
  precedenceBulk: false,
  autoSubmitted: false,
  snippet: "Normal email text",
  attachments: [],
  ...over,
});

const cfg = {
  allowDomains: ["sportsyou.com"],
  allowSenders: [],
  blockSenders: [],
};

describe("prefilterEmail", () => {
  it("blocks Google new sign-in notice", () => {
    const m = mkMail({
      from: "Google <no-reply@accounts.google.com>",
      fromDomain: "accounts.google.com",
      subject: "Security alert: New sign-in on Windows",
      snippet: "Your Google Account was just signed in to from a new Windows device.",
    });
    assert.equal(prefilterEmail(m, cfg).kind, "block");
  });

  it("blocks GitHub app connected notice", () => {
    const m = mkMail({
      from: "GitHub <noreply@github.com>",
      fromDomain: "github.com",
      subject: "[GitHub] A third-party OAuth application was connected to your account",
      snippet: "An application was connected to your GitHub account.",
    });
    assert.equal(prefilterEmail(m, cfg).kind, "block");
  });

  it("blocks 6-digit OTP", () => {
    const m = mkMail({
      from: "Auth <no-reply@service.com>",
      fromDomain: "service.com",
      subject: "Your verification code",
      snippet: "482910 is your verification code. Do not share it.",
    });
    assert.equal(prefilterEmail(m, cfg).kind, "block");
  });

  it("blocks Amazon receipt and List-Unsubscribe marketing", () => {
    const receipt = mkMail({
      from: "Amazon <auto-confirm@amazon.com>",
      fromDomain: "amazon.com",
      subject: "Your Amazon.com order #112-334 has shipped",
      snippet: "Out for delivery tomorrow.",
    });
    assert.equal(prefilterEmail(receipt, cfg).kind, "block");

    const promo = mkMail({
      from: "Store <deals@store.com>",
      fromDomain: "store.com",
      subject: "50% off weekend sale!",
      listUnsubscribe: true,
      snippet: "Shop now!",
    });
    assert.equal(prefilterEmail(promo, cfg).kind, "block");
  });

  it("allows SportsYou notification", () => {
    const m = mkMail({
      from: "SportsYou <noreply@sportsyou.com>",
      fromDomain: "sportsyou.com",
      subject: "New post in Varsity Soccer",
      snippet: "Practice moved to 5:00 PM at Field 2.",
    });
    assert.equal(prefilterEmail(m, cfg).kind, "allow");
  });

  it("marks Critical: password changed as unsure even with bulk headers", () => {
    const m = mkMail({
      from: "Account <no-reply@accounts.google.com>",
      fromDomain: "accounts.google.com",
      subject: "Critical security alert: password was changed",
      listUnsubscribe: true,
      snippet: "Your password was changed. If this wasn't you, review activity.",
    });
    assert.equal(prefilterEmail(m, cfg).kind, "unsure");
  });
});

describe("finalMailAction & parseMailVerdict", () => {
  it("clamps automated page -> now, allow ignore -> digest, and LLM failures", () => {
    const autoMail = mkMail({ from: "Notifications <notifications@sportsyou.com>", fromDomain: "sportsyou.com" });
    const allow = { kind: "allow" as const, why: "allow_domain" };
    const unsure = { kind: "unsure" as const };
    const block = { kind: "block" as const, why: "otp" };

    const vPageTeam: MailVerdict = { action: "page", category: "sportsyou", summary: "practice moved", deadline: null, reason: "team" };
    assert.equal(finalMailAction(allow, vPageTeam, autoMail), "now");

    const vIgnore: MailVerdict = { action: "ignore", category: "sportsyou", summary: "weekly recap", deadline: null, reason: "low" };
    assert.equal(finalMailAction(allow, vIgnore, autoMail), "digest");

    const vSec: MailVerdict = { action: "page", category: "security", summary: "pw changed", deadline: null, reason: "sec" };
    assert.equal(finalMailAction(unsure, vSec, autoMail), "page");

    assert.equal(finalMailAction(block, vSec, autoMail), "ignore");
    assert.equal(finalMailAction(allow, undefined, autoMail), "now");
    assert.equal(finalMailAction(unsure, undefined, autoMail), "digest");
  });

  it("parses valid verdict JSON and rejects bad actions", () => {
    const ok = parseMailVerdict(JSON.stringify({
      action: "now",
      category: "sportsyou",
      summary: "Game tonight at 6",
      deadline: "today 6pm",
      reason: "game update",
    }));
    assert.ok(ok);
    assert.equal(ok.action, "now");
    assert.equal(parseMailVerdict('{"action":"delete"}'), undefined);
  });
});

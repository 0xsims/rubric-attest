// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Echelon Intelligence Group LLC
/**
 * HCS anchor guard tests for step 5 (`anchor`), the only path in this repo that
 * reads HCS anchor messages (verify.ts → mirror.ts collectMessages → reassemble).
 *
 * Part 1, the payer check: a message counts only if its payer is in the
 * anchor-payer list taken from existing config (BUILT_IN_ANCHOR_PAYERS, or an
 * explicit --keys file). Wrong, missing and operator payer, and the recorded
 * mainnet fixture.
 *
 * Part 2, the PQ-seal guard (.ci/issues/hcs-anchor-pq-seal.md): cases that need
 * the record v2 anchor format (tracked to tenprint-ai/rubric-protocol#423) use
 * the repo's existing skip-with-reason convention (mainnet.test.ts). None of
 * them asserts today's unsealed acceptance. Only the case that holds today
 * without the new format (a message root that does not match the payload) runs.
 *
 * Positive controls assert only that the payer check accepted the message
 * (payer reported, one genuine message, step 5 not refused for origin). They
 * never assert step 5 PASS, exit 0 or the verdict: every message here is an
 * unsealed rubric-anchor/2 message, and whether that may PASS is the open
 * release decision in .ci/issues/hcs-anchor-pq-seal.md. Pinning it here would
 * pin the gap tracked to tenprint-ai/rubric-protocol#423.
 *
 * TEST keys only (test/vectors/test-keys.json), except the recorded mainnet
 * fixture block, which uses the recorded production PUBLIC keys
 * (rubric-keys.json); no secret key material. No network.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { verify, type Report } from "../src/verify.js";
import { BUILT_IN_ANCHOR_PAYERS } from "../src/constants.js";
import { FOREIGN, PINNED, anchorBody, chunked, clone, fakeNet, keysFile, noSleep, single, tieredFixture, tsFromMs, type Json, type MirrorMsg } from "./helpers.js";

async function rv(record: Json, bundle: Json, messages: unknown[], pinnedKeys?: Json): Promise<Report> {
  const net = fakeNet({ messages: messages as MirrorMsg[], keys: keysFile({ anchorPayers: [PINNED] }) });
  return verify({ record, anchorBundle: bundle, keys: pinnedKeys, fetch: net.fetch, sleep: noSleep });
}

const anchorStep = (r: Report) => r.steps.find((s) => s.name === "anchor")!;

/** Step 5 found no counting message: UNSUPPORTED ANCHOR_ORIGIN_UNVERIFIED, exit 3, never PASS, nothing reported as the anchor. */
function expectOriginUnverified(r: Report) {
  expect({ status: anchorStep(r).status, reason: anchorStep(r).reason }).toEqual({ status: "UNSUPPORTED", reason: "ANCHOR_ORIGIN_UNVERIFIED" });
  expect(r.exitCode).toBe(3);
  expect(r.verdict).not.toBe("PASS");
  expect(r.anchor.genuineMessages).toBe(0);
  expect(r.anchor.payerAccountId).toBeNull();
  expect(r.anchor.consensusTimestamp).toBeNull();
}

/**
 * The payer check accepted `payer`'s message. Deliberately says nothing about step 5 PASS, exit code or
 * verdict: the message is unsealed, and that outcome is not decided here (see the header).
 */
function expectPayerAccepted(r: Report, payer: string) {
  expect(anchorStep(r).reason).not.toBe("ANCHOR_ORIGIN_UNVERIFIED");
  expect(r.anchor.genuineMessages).toBe(1);
  expect(r.anchor.payerAccountId).toBe(payer);
}

// ===================================================================================
describe("payer check: step 5 counts only messages paid by the configured operator account", () => {
  it("the operator account comes from existing config (the built-in anchor-payer list), not from the test", () => {
    expect(BUILT_IN_ANCHOR_PAYERS).toEqual([PINNED]);
  });

  it("operator payer → the payer check accepts it, operator reported as the payer", async () => {
    const f = tieredFixture();
    const r = await rv(f.record, f.bundle, f.messages);
    expectPayerAccepted(r, BUILT_IN_ANCHOR_PAYERS[0]!);
    expect(r.anchorPayers).toMatchObject({ source: "built-in", accounts: [...BUILT_IN_ANCHOR_PAYERS] });
  });

  it("operator payer from an explicit --keys file replaces the built-in list", async () => {
    const f = tieredFixture();
    const op = "0.0.4242";
    const r = await rv(f.record, f.bundle, [single(f.body, 309001, tsFromMs(f.anchorTsMs), op)], keysFile({ anchorPayers: [op] }));
    expectPayerAccepted(r, op);
    expect(r.anchorPayers).toMatchObject({ accounts: [op] });
    // The same message under the built-in payer no longer counts once --keys names another operator.
    const r2 = await rv(f.record, f.bundle, f.messages, keysFile({ anchorPayers: [op] }));
    expectOriginUnverified(r2);
  });

  it("wrong payer: the only matching message is paid by another account → never PASS", async () => {
    const f = tieredFixture();
    expectOriginUnverified(await rv(f.record, f.bundle, [single(f.body, 309001, tsFromMs(f.anchorTsMs), FOREIGN)]));
  });

  for (const [label, near] of [
    ["a prefix of the operator id", PINNED.slice(0, -1)],
    ["the operator id with a leading zero", "0.0.03923341"],
    ["the operator id with leading whitespace", ` ${PINNED}`],
    ["the operator id with a trailing space", `${PINNED} `],
    ["the operator id with a tab", `${PINNED}\t`],
    ["the operator id with a no-break space", `${PINNED} `],
    ["the operator id with a trailing newline", `${PINNED}\n`],
    ["the operator id with a checksum suffix", `${PINNED}-abcde`],
  ] as const) {
    it(`wrong payer: ${label} (${JSON.stringify(near)}) → never PASS`, async () => {
      const f = tieredFixture();
      expectOriginUnverified(await rv(f.record, f.bundle, [single(f.body, 309001, tsFromMs(f.anchorTsMs), near)]));
    });
  }

  for (const [label, mutate] of [
    ["field absent", (m: Json) => { delete m.payer_account_id; }],
    ["null", (m: Json) => { m.payer_account_id = null; }],
    ["empty string", (m: Json) => { m.payer_account_id = ""; }],
    ["a number", (m: Json) => { m.payer_account_id = 3923341; }],
    ["an object", (m: Json) => { m.payer_account_id = { account: PINNED }; }],
  ] as const) {
    it(`missing payer (${label}) on the only matching message → never PASS`, async () => {
      const f = tieredFixture();
      const m = clone(f.messages[0]!) as Json;
      mutate(m);
      expectOriginUnverified(await rv(f.record, f.bundle, [m]));
    });
  }

  it("missing payer on one chunk of a genuine chunked message → the message does not count", async () => {
    const f = tieredFixture();
    const extra = { _testPadding: "x".repeat(1100) };
    const [c1, c2] = chunked(anchorBody(f.bundle, extra), [309001, 309002], f.anchorTsMs);
    const bad = clone(c2!) as Json;
    delete bad.payer_account_id;
    expectOriginUnverified(await rv(f.record, f.bundle, [c1!, bad]));
  });

  it("wrong and missing payer messages next to a genuine one are ignored → only the operator's message counts", async () => {
    const f = tieredFixture();
    const forged = single(anchorBody(f.bundle, { aggregateRoot: "e".repeat(64) }), 309000, tsFromMs(f.anchorTsMs - 1000), FOREIGN);
    const noPayer = clone(single(anchorBody(f.bundle, { aggregateRoot: "d".repeat(64) }), 308999, tsFromMs(f.anchorTsMs - 2000))) as Json;
    delete noPayer.payer_account_id;
    const r = await rv(f.record, f.bundle, [noPayer, forged, ...f.messages]);
    expectPayerAccepted(r, PINNED);
    expect(r.anchor).toMatchObject({ payerAccountId: PINNED, sequenceNumber: 309001, genuineMessages: 1 });
  });
});

// ===================================================================================
const MAINNET = new URL("./fixtures/mainnet/tiered/", import.meta.url);
const hasFixture = existsSync(new URL("record.json", MAINNET));
const readFx = (name: string): Json => JSON.parse(readFileSync(new URL(name, MAINNET), "utf8"));

async function rvFixture(messages: Json[]): Promise<Report> {
  const net = fakeNet({ messages, keys: readFx("rubric-keys.json") });
  return verify({ record: readFx("record.json"), anchorBundle: readFx("anchor-bundle.json"), fetch: net.fetch, sleep: noSleep });
}

describe.runIf(hasFixture)("payer check on the existing recorded mainnet fixture (tiered, seq 309269)", () => {
  it("operator payer, as recorded → the payer check accepts it", async () => {
    const r = await rvFixture(readFx("mirror-messages.json"));
    expectPayerAccepted(r, PINNED);
  });

  it("the recorded message re-paid by another account (payer and initial_transaction_id) → never PASS", async () => {
    const msgs = readFx("mirror-messages.json").map((m: Json) => {
      const c = clone(m);
      c.payer_account_id = FOREIGN;
      if (c.chunk_info) c.chunk_info.initial_transaction_id.account_id = FOREIGN;
      return c;
    });
    expectOriginUnverified(await rvFixture(msgs));
  });

  it("the recorded message with its payer removed → never PASS", async () => {
    const msgs = readFx("mirror-messages.json").map((m: Json) => {
      const c = clone(m);
      delete c.payer_account_id;
      return c;
    });
    expectOriginUnverified(await rvFixture(msgs));
  });
});

// ===================================================================================
describe("HCS anchor guard (PQ seal), per .ci/issues/hcs-anchor-pq-seal.md", () => {
  it("root not matching payload (pre-seal half: today's classical root comparison, not a seal check): an operator-paid message whose aggregateRoot is not the recomputed root → FAIL AGGREGATE_ROOT_MISMATCH, exit 1", async () => {
    const f = tieredFixture();
    const r = await rv(f.record, f.bundle, [single(anchorBody(f.bundle, { aggregateRoot: "e".repeat(64) }), 309001, tsFromMs(f.anchorTsMs))]);
    expect({ status: anchorStep(r).status, reason: anchorStep(r).reason }).toEqual({ status: "FAIL", reason: "AGGREGATE_ROOT_MISMATCH" });
    expect(r.exitCode).toBe(1);
    expect(r.verdict).toBe("FAIL");
  });

  const NEEDS_V2 = "needs the record v2 anchor format (sealed checkpoint), tracked to tenprint-ai/rubric-protocol#423; see .ci/issues/hcs-anchor-pq-seal.md";
  it.skip(`SKIPPED: no seal (today's unsealed rubric-anchor/2 message) → step 5 never PASS. ${NEEDS_V2}`, () => {});
  it.skip(`SKIPPED: malformed seal or checkpoint (wrong length, non-canonical encoding, duplicate keys, BOM, oversize, deep nesting, invalid UTF-8) → never PASS. ${NEEDS_V2}`, () => {});
  it.skip(`SKIPPED: bad signature (one bit flipped in the ML-DSA-87 or SLH-DSA seal signature) → never PASS, reported as a bad signature, not as missing. ${NEEDS_V2}`, () => {});
  it.skip(`SKIPPED: seal by a test key not in key history, or outside its window → never PASS. ${NEEDS_V2}`, () => {});
  it.skip(`SKIPPED: checkpoint root not matching the record and bundle, or message hash not the SHA-384 of the fetched checkpoint → FAIL. ${NEEDS_V2}`, () => {});
  it.skip(`SKIPPED: sealed control (correctly sealed by a key-history test key) → PASS, consensus time as time evidence only. ${NEEDS_V2}`, () => {});
});

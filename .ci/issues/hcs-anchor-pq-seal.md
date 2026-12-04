# BLOCKER: @tenprint/verify counts an HCS anchor with no TenPrint PQ seal (needs the anchor format change)

Severity: **BLOCKER** (proof acceptance; correctness of an anchored result: `@tenprint/verify` step 5 PASS and
exit 0).

Status: draft, not yet filed. It is committed on branch `test/hcs-anchor-pq-seal-guard` so the gap travels with
the branch; it is not a GitHub issue until its URL is recorded. The same gap on the service side is
tenprint-ai/rubric-protocol#423, and this gap is tracked to it. The format fix is being specified in the Record v2
anchor addendum, `docs/specs/record-v2-anchor-addendum.md` in tenprint-ai/rubric-protocol
(tenprint-ai/rubric-protocol#425, branch `docs/record-v2-anchor-seal`, not yet merged).

## Threat

Hedera account and topic keys stay classical (Ed25519 or ECDSA secp256k1) until 2027 or later. Topic `0.0.10416909`
has no submit key (`packages/replay-verify/src/constants.ts:16`). Anyone can post to it today. A quantum attacker who
recovers the operator account key `0.0.3923341` can post messages that the mirror reports as paid by it. So
`payer_account_id` proves nothing about who wrote a message. Integrity can come only from a TenPrint ML-DSA seal over
SHA-384. HCS gives **time evidence only**: these bytes existed at consensus time T.

## The gap

`RUBRIC_TIER2_ANCHOR` messages (`rubric-anchor/2`) carry no TenPrint PQ seal over `aggregateRoot` or any other field.

| Path | What it accepts today | Result for a message forged under the operator key |
| --- | --- | --- |
| `packages/replay-verify/src/verify.ts:570-677`, step 5 `anchor` | A reassembled message whose payer is in the pinned list (`mirror.ts:134` `chunkPassesOrigin`, `verify.ts:616`), `type` = `RUBRIC_TIER2_ANCHOR`, `anchorId` = the bundle's, schema/tree/alg as expected, `aggregateRoot` = the recomputed root, counts that agree | Step 5 PASS. With steps 1-4 passing on a record and bundle the attacker controls (the bundle is caller input), the verdict is PASS, exit 0, with the forged message's consensus time |
| `packages/replay-verify/src/verify.ts:639-640`, `anchorTsNs` | The earliest matching message's consensus time is the anchor time for the retired-key rule (`retiredBlock`, `:301`) | Time only. A forged message is posted after the real one, so it cannot place a signature before `rotatedAt`. It can only stand in where no real anchor exists |
| `packages/replay-verify/src/mirror.ts:163` `reassemble` | Payer-filtered chunks, grouped by payer and initial transaction id | Feeds step 5 |
| `packages/replay-verify/scripts/record-mirror-window.mjs`, `scripts/replay-fixture.mjs` | Record and replay mirror windows for tests | Fixtures only. Every recorded `anchored` fixture (`test/fixtures/mainnet/tiered/mirror-messages.json`) is an unsealed message the verifier accepts |

Not readers of HCS messages, checked and out of scope: `packages/verify` (`@rubric-protocol/decision-verify`, which
says it does not contact HCS: `src/verify.ts:10`, `src/ports.ts:94`), `packages/attest-index` (stores `aggregateRoot`,
`hcsSequences` and `hcsConsensusTs` from its input. It fetches nothing, but its anchor columns are claims, not
verified anchors), `packages/evidence` (no network: `src/adapters.ts:5`), and
`tools/verify-with-openssl` (prints that it does not check the HCS anchor: `verify-with-openssl.sh:227`).

### The payer check is present

The interim mitigation the rubric-protocol draft asks for (the operator payer rule, foreign chunks refused) is
already in this verifier and covered: `mirror.ts:134` checks each chunk before reassembly, and
`packages/replay-verify/test/verify.test.ts` tests a forged chunk from another payer, a forged message with
another `aggregateRoot`, an unpinned payer, a payer that differs from `initial_transaction_id`, a missing chunk after
a dropped forgery, and a repeated chunk number (`:131`, `:140`, `:271`, `:561`, `:567`, `:576`, `:585`). No payer
fix is needed in this repository.

### Why a verifier-only fix is not possible

There is nothing to verify. No message on the topic carries a seal, and the seal format and its checkpoint do not
exist yet (the addendum defines them). Requiring a seal in step 5 today would turn every PASS into UNSUPPORTED. That
change is right only once the format ships and the service publishes sealed checkpoints. Until then, which verdict an
unsealed anchor gets is a release decision for Scott. The options are UNSUPPORTED (`ANCHOR_UNSEALED`), or PASS
with a time-evidence-only note. It is not made here.

## Format change needed (rubric-protocol, Record v2 anchor addendum)

1. The anchor message payload carries the tagged SHA-384 of a sealed checkpoint. The checkpoint is signed with
   ML-DSA-87 and SLH-DSA per record v2. The PQ signatures stay off-chain.
2. A reader counts an anchor only after fetching the checkpoint, verifying both signatures against key history (the
   algorithm and key come from key history, never from the message), and matching the hash.
3. HCS gives time evidence only. The payer check and topic submit key are defense in depth, never integrity.
4. Legacy v1 and v2 anchors stay time evidence only.
5. The anchor message body and the fetched checkpoint are parsed strictly (no duplicate keys, no BOM, size and depth
   caps). Today `mirror.ts:150` `decodeBody` uses `JSON.parse`, which resolves a duplicate `aggregateRoot` last-wins.

## What this branch adds

`packages/replay-verify/test/hcs-anchor-guard.test.ts`:

- **Payer check:**
  - the operator comes from config (`BUILT_IN_ANCHOR_PAYERS`, or an explicit `--keys` file);
  - operator payer → the payer check accepts it. No test in this file asserts step 5 PASS or exit 0 on an unsealed
    message, so none pins today's unsealed acceptance. The existing `test/verify.test.ts:105` and
    `test/mainnet.test.ts:44` do assert PASS on unsealed fixtures, and this file's root-mismatch case asserts FAIL
    `AGGREGATE_ROOT_MISMATCH` on an unsealed message; all three must be re-expected when the fix lands (under "no seal
    → not evidence", an unsealed wrong-root message must not turn a genuine record into FAIL; the FAIL vs UNSUPPORTED
    precedence belongs in the addendum's table);
  - wrong payer, including prefix, leading-zero, whitespace and checksum forms → `ANCHOR_ORIGIN_UNVERIFIED`;
  - missing payer (absent, null, empty, number, object, or on one chunk) → `ANCHOR_ORIGIN_UNVERIFIED`. These are
    refused in `parseMirrorMessage` (`mirror.ts:28-37`) before `chunkPassesOrigin`, except the empty string, which
    `chunkPassesOrigin` (`mirror.ts:135`) refuses; the one-chunk case goes through the missing-chunk path. The results
    are right; the layer is not always the one the test names suggest;
  - the recorded mainnet fixture: as recorded → the payer check accepts it; re-paid by another account → never
    PASS; payer removed → never PASS.
  - Open follow-up: the no-break-space payer case (`hcs-anchor-guard.test.ts:97`) holds a literal invisible U+00A0.
    If a formatter turns it into a normal space, the case silently duplicates the trailing-space one. Rewrite it as
    `PINNED + String.fromCharCode(0xa0)` (the agent's Edit tool could not match the literal character).
- **Root not matching payload:** a message root that differs from the recomputed root → FAIL
  `AGGREGATE_ROOT_MISMATCH`. This is the only guard case that runs today.
- **Skipped with a reason:** the other five guard cases below. They use the repo's existing `it.skip("SKIPPED: …")`
  convention (`test/mainnet.test.ts:98`), each naming #423. None asserts today's unsealed acceptance. They are:
  - no seal;
  - malformed seal;
  - bad signature;
  - key not in key history;
  - sealed control;
  - also skipped: the checkpoint-hash variant of "root not matching payload".

## Guard tests to land with the fix

For step 5 of `@tenprint/verify` (`verify.ts` step `anchor`), run through the real `verify()` and CLI `main()` with
the mirror stubbed at the fetch layer, as `test/verify.test.ts` and `test/cli.test.ts` do today. Each case uses a test
key in a test key history, never a production key:

| Case | Expected |
| --- | --- |
| No seal (today's `rubric-anchor/2` message) | not evidence: step 5 never PASS. Verdict per the release decision above |
| Malformed seal or checkpoint (wrong length, non-canonical hex or base64, duplicate keys, BOM, oversize, deep nesting, invalid UTF-8) | not evidence, never PASS |
| Well-formed checkpoint, one bit flipped in the ML-DSA-87 or the SLH-DSA signature | not evidence, never PASS. Reported as a bad signature, not as missing |
| Signed by a test key not in key history, or outside its window | not evidence, never PASS |
| Checkpoint root ≠ SHA-384 root of the record and bundle, or message hash ≠ SHA-384 of the fetched checkpoint | not evidence, FAIL on the mismatch |
| Correctly sealed by a key-history test key (control) | PASS, with the consensus time as time evidence only |

Each must be shown failing on today's code with `git restore --worktree --source=HEAD`. Where the cases form a truth
table, generate every combination with a property test.

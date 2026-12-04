# Owner/store independent spec repair delta

Original package before: `/tmp/cogseed-service-execution-owner-before-6v6f13mj` (unaltered manifest). The original frozen 13-test package patch is restored at `docs/service-execution-owner.patch`.

Repair-before: `/tmp/cogseed-service-owner-review-repair-before-ocjhqvnz`, manifest `/tmp/cogseed-service-owner-review-repair-before-ocjhqvnz/manifest.json`. This is explicitly a reconstructed copy of the frozen pre-review state, produced by undoing only the two reviewed code corrections/new fixture scaffolding, not a claim of a historical filesystem snapshot. `/tmp/cogseed-service-owner-review-repair-before-ocjhqvnz/RECONSTRUCTION.md` records this provenance; original repository source was never rolled back. Plato is asked to compare these bytes against its earlier read. Separate repair patch: `docs/service-execution-owner-review-repair.patch`, applied AFTER the frozen package. Do not reverse-check the frozen package against final repaired code without first accounting for the repair.

P1 repair: pairing preview retains original account plus endpoint/contact facts; passes the original guard into the pre-existing bind/register function parameters and their real commit predicate, using active bridge handle checks. No app-wiring/remote-node edits. DTO unchanged.

P2 repair: strict bounded/trim expiry at preview and common full receipt-schema check before generated receipt append. Padded RFC date is parseable but storage-invalid; both preview and commit now reject without modifying ledger.

RED two business failures were demonstrated before correction (first padded ISO fixture was a parser-invalid test fixture, then corrected to RFC and produced intended RED). GREEN: new package file 15 tests passed after repair; final actual remote store + actual bind + real lock endpoint-change case ran alone and passed. Thus 16 distinct cases, not old matrix accumulation. Latest instruction forbids repeating the original13; no further test run is planned. No typecheck/full/app/model/network and no git mutations.

## Independent re-review result

Plato completed read-only spec then limited quality review of frozen + independent repair and approved this scoped combination; original P1/P2 closed, no further mustfix in this scope. It verified all manifest hashes and for all four source/test files: original before + frozen patch = reconstructed repair-before; reconstructed repair-before + independent repair = current source. Reconstructed content agrees with previously read state, but reviewer did not retain original four-file full hashes and therefore cannot prove a historical disk snapshot. This evidence intentionally claims byte-chain consistency and disclosed reconstruction only. Review turn `01a23307-9338-7a42-bb46-2a77ce8a2a78` completed, no reviewer tests/typecheck. No endpoint/account authorization or end-to-end execution success is inferred.

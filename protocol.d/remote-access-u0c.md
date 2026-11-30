# protocol.d/remote-access-u0c — `session/release`, `session/open{adopt}`, `ReleaseRefused`

**What broke.** Three additive-looking changes that a mixed pair cannot survive
as a hop:

- a new method, `session/release` (`Method.Release`);
- a new field, `session/open` `adopt?: boolean`;
- a new error code, `DomainErrorCode.ReleaseRefused` (`-32023`), whose
  `data.reason` is a `ReleaseRefusedReason`.

**Why the number must move.** Skew is *safe* but *opaque*
(`docs/feat/remote-access-u0c.md` Preconditions): `OpenParamsSchema` is a strip
object, so an older daemon silently drops `adopt` and answers `UnknownSession`,
and an older daemon answers `MethodNotFound` to `session/release`. Both are
definite errors — no silent drop — but they surface MID-HOP, after the laptop
has already flipped the session's ownership marker, as two unrelated errors
instead of one honest "these two builds do not match". The bump turns it into a
clean `VersionMismatch` at `initialize`, which is the whole point of the rule.
Pre-public: no compat shim, no capability negotiation.

**Concretely.** A laptop on this build fails at `initialize` against an older
`tentacle daemon` (e.g. a long-running `~/assistant` daemon) instead of
half-handing a session over. A display-class addition would need no bump; a new
method and a new error code alone would not either. What forces it is that the
new field is *consumed by an already-written laptop path* (RA3′) whose failure
mode on skew is a half-completed hand-over.

Recorded as a drift from `docs/feat/remote-access.md:558` ("no bump is needed"),
per U0c D5.

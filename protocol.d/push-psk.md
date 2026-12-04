pushes and Live Activity states are sealed with a shared secret (docs/feat/push-psk.md)

`device/push_register` gains a REQUIRED `psk`: the 32-byte secret (43 base64url
characters, canonical) the phone makes per computer and sends once over the
hybrid device channel. The daemon stores it beside the push key and mixes it into
every seal, so HPKE mode moves from Auth (2) to AuthPSK (3) and both `info`
strings from `/1` to `/2`.

This is a clean break with no fallback — an optional field or an Auth-mode
fallback would be a downgrade path to exactly the seal this change retires — so
an old app and a new daemon (either way round) must fail loudly at `initialize`
with `VersionMismatch` rather than open each other's traffic as a placeholder.

The APNs envelope is NOT part of the break: its `v` stays 1 and its shape is
unchanged, because the relay parses that schema and closes a control socket on a
frame it cannot parse.

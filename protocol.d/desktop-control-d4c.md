# desktop-control-d4c — the chosen lease duration on the wire

**What broke:** `session/resolve_permission` gains `leaseMinutes` and
`session/desktop_lease_extend` gains `minutes` (both optional int 1..240;
absent = the default 10). The person who grants desktop control may now pick
the lease duration (10 min default, up to 4 h) on the phone and in the PC TUI
(docs/feat/desktop-control-d4c.md).

**Why the number must move:** the new fields are free by themselves (an older
peer drops an unknown field), and that is exactly the problem — an older
daemon would parse the answer, **silently drop the person's choice** and grant
ten minutes, and an older client would never offer the field while its lease
answer still said «Allow 10 min». A silent drop of a person's decision is the
one failure mode AGENTS §8 forbids, and pre-public a bump costs nothing, so a
mixed pair must fail loudly with `VersionMismatch` at `initialize`.

**Not affected:** the option ids, `DesktopLeaseView` and every other desktop
method keep their shape; no field changed or was removed.

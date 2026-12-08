`turn_notice` replaces `truncated_reply` (docs/feat/context-turn-notice.md D2). The
old display kind is REMOVED from the union, not kept beside it: two kinds for one
fact is debt, and pre-public a breaking change is allowed when it improves the
design (AGENTS §7). A newer daemon's `turn_notice` is display, so an older client
would skip it — but its `truncated_reply` frames no longer parse, hence the
number must move so a mixed-version pair fails cleanly with `VersionMismatch` at
`initialize` instead of dropping a cut-reply notice mid-turn.

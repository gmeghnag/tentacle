A scheduled wake's armed table and a session's auto-accept now MOVE with a
hand-over between the laptop worker and the project's daemon
(docs/feat/hop-carry-schedules.md): a release / a daemon transition no longer
refuses armed schedules, `ReleaseRefusedReason` loses `"schedules"`, `OpenParams`
gains `schedules`, and the new `session/hold` answers the carry as of the hold.
A mixed pair would silently DROP the carried table (strip schemas) and a client
would take the daemon's refusal as permanent, so the number must move.

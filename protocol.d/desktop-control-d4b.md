A desktop-control GRANT ask now has THREE answers instead of two: a new option id
`desktop_lease` («Allow 10 min») sits second, and the MEANING of `allow_once` on
such an ask narrows — it used to open a 10-minute lease and now allows only that
one action. A mixed pair is unsafe in the silent direction: an old daemon answers
a person's «Allow once» by opening the lease, and an old client cannot send
`desktop_lease` at all, so both would act on a different decision than the one
made. `initialize` must therefore refuse the pair rather than muddle through —
`PROTOCOL_VERSION` moves.

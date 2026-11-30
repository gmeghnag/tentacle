A `permission_request` whose `tool` is `desktop_action` (a keystroke, click,
capture or window action on the user's OWN desktop, docs/feat/desktop-control.md)
must NEVER be auto-accepted, and is offered allow-once or deny only — never
"always". The schema did not change (`permission_request.tool` is a free string);
the MEANING did: an older client does not map the tool to a kind, so it reads the
ask as an ordinary `tool` ask, which its session auto-accept answers on its own
turn and which it offers "always". That means a model acting on the person's
machine with no human in the loop, so a mixed pair must fail at `initialize`
instead of going silent. Same shape as the earlier browser_action bump.

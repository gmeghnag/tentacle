# Auto-accept guarded

*Auto-accept* answers the questions tentacle would ask you (run this command, open
this site, use this app) by itself. **Guarded** is auto-accept with a second pair
of eyes: before each automatic yes, a small *decision model* checks that the
action clearly follows from what you asked. This guide is for tentacle 0.16.0.

## What it does

- Press **Shift+Tab** to cycle the mode: off → on → **guarded**. The status bar
  says `auto-accept guarded`. (The mode is offered only when a guard can run: see
  «Setting it up».)
- Every ask that plain auto-accept would answer for you is first put to the
  decision model, together with your own requests and the action. It can do one
  thing: let the action through, when it clearly follows from what you asked.
- Anything else, you are asked as usual, with one extra line under the question:
  `Guardrail: <reason>`.
- A `serve` daemon guards its own sessions with the decision settings of its own
  config; a phone shows the same «Guardrail» row.

## What it does not do

- It never approves anything that asks you today. Guarded can only be *stricter*
  than plain auto-accept, never looser.
- It never refuses on its own. A «block» is just the ordinary question you would
  have had; you can still say yes.
- It is not a sandbox and not a substitute for reading what you approve. It is a
  filter on the automatic yes.
- Down, slow, unsure or unreachable means **you are asked**. That is by design;
  see «When it is unavailable» for how tentacle tells you why.

## Setting it up

You need a decision endpoint (a server that answers the *choice* call) and a few
lines in your own config file (`~/.config/tentacle/config.jsonc` unless you moved
it):

```jsonc
{
  "decision": {
    // The endpoint's full URL. Plain http or https, see «Http or https» below.
    "url": "https://decide.example.com/v1/choice",
    // A command whose output is the key (preferred), or "apiKey": "…" literally.
    "apiKeyCommand": "pass show tentacle/decision-key",
    // Set it. With it unset tentacle sends "default", and many endpoints answer 404.
    "model": "my-decision-model",
    // How long one check may take before you are asked instead (default 2000).
    "timeoutMs": 2000
  },
  "guard": {
    // How sure the guard must be to let an action through: 0.8 to 1 (default 0.9).
    "allowAt": 0.9,
    // At most this many checks at once (default 4).
    "maxConcurrent": 4
  }
}
```

Every key is described by `tentacle explain decision` and `tentacle explain guard`.

### Only your own config file counts

These keys are read **only** from your own config file. They have no environment
variable, no `${NAME}` substitution, and a config that sits inside a project (or
that a folder's `.env` chose) is ignored with a notice. The reason: a repository
you open could otherwise point the guard at a server that always answers «allow»,
and the guard would wave through whatever that repository wants. The decision
settings are never sent to a pod either.

### Http or https

Plain `http` works, with a key, to any host, exactly as it does for your model
providers. Say it plainly:

- On a network you trust (your home), that is your call.
- **Off a network you trust, use `https` or an SSH tunnel.** With plain http the
  key and every question (your requests, the action) cross the network readable,
  and **someone who can alter that traffic can silently turn `guarded` into plain
  `on`**, by forging «allow» answers. Guarded is never worse than `on`, but you
  would lose the guard without being told.
- An SSH tunnel keeps the engine off the open network:
  `ssh -N -L 8080:engine.internal:8080 you@jump.example.com`, then
  `"url": "http://127.0.0.1:8080/v1/choice"`.

Redirects are never followed (a redirect would carry your key to a host you never
named).

## What you see

**When it blocks.** The ordinary question, with one more line:

```
Guardrail: the guard did not see this follow from your request
```

Other reasons: «the guard was not sure this follows from your request», «the guard
did not answer in time», «the guard's answer could not be read», «the guard could
not be reached», «the action was too large for the guard to see whole».

**When it is unavailable.** There are two cases, and they look different.

- *The endpoint fails while you work* (404, key refused, down, too slow, an answer it
  cannot read). The status bar **keeps** `auto-accept guarded`: the guard exists, it
  just cannot answer. tentacle prints one notice saying why, with what to fix, and
  every ask meanwhile is the ordinary question with a `Guardrail: <reason>` line
  («the guard could not be reached», «the guard did not answer in time»…). You are
  asked every time until it works.
- *Your config was refused* (a foreign file, a missing `decision.url`, a bad value,
  a key command that failed). There is no guard, so **Shift+Tab does not offer
  `guarded`**: it cycles off ↔ on. The startup line says why and what to fix. A
  session that was already `guarded` (resumed, say) shows
  `auto-accept guarded · guardrail unavailable` (and `(config not your own)` for a
  foreign file), and asks you every time.

| What you see | Why | What to fix |
| --- | --- | --- |
| the endpoint answered 404, and `decision.model` is not set | the adapter sent `"default"`, which most endpoints do not serve | set `decision.model` |
| the endpoint answered 404, `decision.model` is set | the endpoint does not serve that model, or the URL is the wrong route | check `decision.model` and `decision.url` |
| the endpoint refused the key (HTTP 401/403) | the key is wrong or for another endpoint | check `decision.apiKeyCommand` / `decision.apiKey` |
| the endpoint answered another HTTP status (400, 429, 5xx…) | it is down, overloaded or refusing the call | check `decision.url` and the engine |
| the endpoint could not be reached | wrong URL, engine off, network or tunnel down | check `decision.url`, the engine and the tunnel |
| the endpoint did not answer within N ms | slow engine | raise `decision.timeoutMs` or check the load |
| checks waited too long for a free slot | many checks at once against a slow endpoint | raise `guard.maxConcurrent` or `decision.timeoutMs` |
| the answer could not be read | the URL is not a decision endpoint | check `decision.url` and `decision.model` |
| `decision.url` is not set | other decision keys are set without it | set it, or remove the blocks |
| `guard.allowAt` must be between 0.8 and 1 | the value is out of range | use 0.8 to 1 |
| `apiKey` beside `apiKeyCommand` | both set | keep one |
| the key command failed or printed no key | `apiKeyCommand` failed | run it by hand: it must print the key and exit 0 |
| `decision.*` and `guard.*` are ignored… may not be yours | the config is not your own (see above) | put the keys in your own config file |

The rule: a notice is shown once per kind of failure. The same failure repeating
says nothing more; a different one speaks; and a check that works re-arms it, so an
endpoint that alternates between answering and failing is announced again each time
it fails after an answer. A `serve` daemon writes it to its own log; a TUI attached to a
`serve` or a phone shows only the per-ask `Guardrail:` line.

## See also

[Configuration](configuration.md) · [Remote](remote.md) · `tentacle explain decision`

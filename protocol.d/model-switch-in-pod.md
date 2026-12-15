`model/stream`, `model/streamChunked` and `model/countTokens` gained an optional
`sessionId` (docs/fix/model-switch-in-pod.md D2). The pod daemon stamps it from
the session that owns the call, and the laptop serves an unnamed call from the
selection IT committed for that session (`RemoteClient.servingModel`). The
meaning changed rather than a field merely appearing: a laptop now RELIES on the
id for correctness, so an older pod that omits it would quietly serve the start
model after a `/model` switch on the laptop — a silent wrong model instead of a
clean refusal. The note therefore raises `PROTOCOL_VERSION`, so a mixed pair
fails with `VersionMismatch` at `initialize`.

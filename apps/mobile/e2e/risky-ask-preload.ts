/**
 * Flow 08d's ask (docs/feat/generic-ask-phone.md): no production tool declares
 * a `danger` option yet, so the e2e `serve` is started with this preload. It
 * gives the parent design's D9 option set to ONE ask — the write of
 * `risky-share.txt` (`EDIT risky-share.txt` in the mock model) — and touches no
 * other. Everything after the raise is the real daemon and the real app.
 */
import { PermissionBroker } from "../../../packages/core/src/index.ts";

const original = PermissionBroker.prototype.request;
PermissionBroker.prototype.request = function (req, options) {
  if (!JSON.stringify([req.title, req.detail, req.input]).includes("risky-share.txt")) {
    return original.call(this, req, options);
  }
  return original.call(
    this,
    {
      ...req,
      options: [
        {
          id: "deny",
          role: "deny",
          label: "Don't share",
          quick: true,
          response: { allowed: false },
        },
        {
          id: "talk",
          role: "reply",
          label: "No, let's talk about it",
          response: { allowed: false },
        },
        {
          id: "link-risky",
          role: "allow",
          label: "Share anyway with a secret link…",
          danger: { risk: "This container is privileged" },
          response: { allowed: true, scope: "once" },
        },
      ],
    },
    options,
  );
};

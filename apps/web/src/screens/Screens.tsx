import type { WebLinkState } from "@tentacle/client/web-link";
import type { WebPqRefusal } from "@tentacle/transport/pq-webcrypto";
import { Qr } from "../Qr.tsx";
import { renewsIn } from "../expiry.ts";
import type { EndedWhy } from "../page.ts";
import { S, compareLine, endedLines, unsupportedReason } from "../strings.ts";

export function Centered({ children }: { readonly children: React.ReactNode }) {
  return <main className="centered">{children}</main>;
}

export function Detecting() {
  return (
    <Centered>
      <p>{S.detecting}</p>
    </Centered>
  );
}

export function Unsupported({ reason }: { readonly reason: WebPqRefusal }) {
  return (
    <Centered>
      <h1>{S.unsupportedTitle}</h1>
      <p>{S.unsupportedBase}</p>
      <p className="muted">{unsupportedReason(reason)}</p>
    </Centered>
  );
}

/** Landing (QR) and Compare (SAS): S4's link states, rendered. */
export function Linking({
  link,
  now,
  onStartAgain,
}: {
  readonly link: WebLinkState;
  readonly now: number;
  readonly onStartAgain: () => void;
}) {
  switch (link.kind) {
    case "starting":
    case "linked":
      return (
        <Centered>
          <h1>{S.landingTitle}</h1>
          <p>{S.preparing}</p>
        </Centered>
      );
    case "showing":
      return (
        <Centered>
          <h1>{S.landingTitle}</h1>
          <p>{S.landingHow}</p>
          <Qr text={link.code.qr} label={S.qrLabel} />
          <p className="muted">{renewsIn(link.shownAt, now)}</p>
          <footer className="muted">{S.landingFooter}</footer>
        </Centered>
      );
    case "comparing":
      return (
        <Centered>
          <h1 className="sas">{compareLine(link.sas)}</h1>
          <p>{S.compareWaiting}</p>
        </Centered>
      );
    case "expired":
    case "refused":
      return (
        <Centered>
          <p>{link.kind === "expired" ? S.linkExpired : S.linkRefused}</p>
          <button type="button" onClick={onStartAgain}>
            {S.startAgain}
          </button>
        </Centered>
      );
  }
}

export function Ended({
  why,
  onStartAgain,
}: { readonly why: EndedWhy; readonly onStartAgain: () => void }) {
  const lines = endedLines(why);
  return (
    <Centered>
      <h1>{lines.title}</h1>
      <p>{lines.body}</p>
      <p className="muted">{lines.hint}</p>
      <button type="button" onClick={onStartAgain}>
        {S.startAgain}
      </button>
    </Centered>
  );
}

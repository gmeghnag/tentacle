import { useEffect, useState, useSyncExternalStore } from "react";
import type { PageDriver } from "./link-driver.ts";
import { motionCss } from "./motion-css.ts";
import { Centered, Detecting, Ended, Linking, Unsupported } from "./screens/Screens.tsx";
import { Session } from "./screens/Session.tsx";
import { S } from "./strings.ts";

/** A once-a-second clock for the countdowns (presentation only). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The phone's curves as keyframes, rendered once (docs/feat/web-v2-rail.md D4). */
const MOTION = motionCss();

export function App({ driver }: { readonly driver: PageDriver }) {
  return (
    <>
      <style>{MOTION}</style>
      <Pages driver={driver} />
    </>
  );
}

function Pages({ driver }: { readonly driver: PageDriver }) {
  const state = useSyncExternalStore(driver.subscribe, driver.state);
  const now = useNow();
  switch (state.kind) {
    case "detecting":
      return <Detecting />;
    case "unsupported":
      return <Unsupported reason={state.reason} />;
    case "linking":
      return <Linking link={state.link} now={now} onStartAgain={driver.startAgain} />;
    case "connecting":
      return (
        <Centered>
          <p>{S.connecting}</p>
        </Centered>
      );
    case "session": {
      const session = driver.session();
      return session === null ? (
        <Centered>
          <p>{S.connecting}</p>
        </Centered>
      ) : (
        <Session
          session={session}
          granted={state.granted}
          now={now}
          onDisconnect={driver.disconnect}
        />
      );
    }
    case "ended":
      return <Ended why={state.why} onStartAgain={driver.startAgain} />;
  }
}

/**
 * Connect a browser (docs/feat/web-grant-pairing.md §5): the in-app scanner
 * (never an OS deep link), then ONE confirm sheet. It WIRES only: the flow is
 * `web-grant-flow.ts`, the sheet is `web-grant-sheet.ts`, the camera is the
 * one `scanner.tsx` seam; the RPCs and device authentication are the App's
 * callbacks. Nothing about a grant is stored on the phone.
 */
import type { DeviceWebGrantParams, DeviceWebGrantResult } from "@tentacle/protocol";
import { type JSX, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { QrScanner, usePairingCamera } from "../scanner.tsx";
import { type Palette, typography } from "../theme.ts";
import { PillButton } from "../ui/PillButton.tsx";
import { Text } from "../ui/Text.tsx";
import { WebGrantSheet } from "../ui/WebGrantSheet.tsx";
import { INITIAL_WEB_GRANT_FLOW, shouldGrant, webGrantFlowReduce } from "../web-grant-flow.ts";
import {
  DEFAULT_CHOICES,
  type GrantDurationH,
  type SheetChoices,
  type SheetComputer,
  type SheetSession,
  grantParamsOf,
  webGrantSheetView,
} from "../web-grant-sheet.ts";

export interface ConnectBrowserProps {
  readonly palette: Palette;
  readonly computers: readonly SheetComputer[];
  readonly lastComputerId?: string;
  /** The lock capability (`lock-auth.capability`): `none` = no passcode at all (decision 3). */
  readonly readCapability: () => Promise<"ok" | "none" | "unknown">;
  readonly listSessions: (computerId: string) => Promise<readonly SheetSession[]>;
  /** Device authentication with this prompt; `true` = confirmed. */
  readonly authenticate: (prompt: string) => Promise<boolean>;
  readonly grant: (
    computerId: string,
    params: DeviceWebGrantParams,
  ) => Promise<DeviceWebGrantResult>;
  readonly onClose: () => void;
}

export function ConnectBrowserScreen(props: ConnectBrowserProps): JSX.Element {
  const { palette, computers, listSessions, authenticate, grant } = props;
  const [state, dispatch] = useReducer(webGrantFlowReduce, INITIAL_WEB_GRANT_FLOW);
  const [choices, setChoices] = useState<SheetChoices>(DEFAULT_CHOICES);
  const [sessions, setSessions] = useState<readonly SheetSession[]>([]);
  const target = useRef<string | undefined>(undefined);
  const [passcode, setPasscode] = useState<"ok" | "none" | "unknown">("unknown");
  const readCapability = useRef(props.readCapability);
  useEffect(() => {
    void readCapability.current().then(setPasscode, () => setPasscode("unknown"));
  }, []);
  const camera = usePairingCamera(
    (text) => dispatch({ type: "scanned", text }),
    state.name === "scanning",
  );

  // (Re-)list the live sessions whenever the sheet opens or says one ended.
  // Keyed on the connected ids (a STRING), not the array, so a parent re-render
  // never re-lists; the callback is read through a ref for the same reason.
  const listKey = state.name === "confirm" ? (state.notice ?? "open") : undefined;
  const connectedIds = computers
    .filter((c) => c.connected)
    .map((c) => c.id)
    .join("\n");
  const lister = useRef(listSessions);
  lister.current = listSessions;
  useEffect(() => {
    if (listKey === undefined) return;
    let live = true;
    const ids = connectedIds === "" ? [] : connectedIds.split("\n");
    void Promise.all(
      ids.map((id) => lister.current(id).catch(() => [] as readonly SheetSession[])),
    ).then((all) => {
      if (live) setSessions(all.flat());
    });
    return () => {
      live = false;
    };
  }, [listKey, connectedIds]);

  const payload = "payload" in state ? state.payload : undefined;
  const view =
    payload === undefined
      ? undefined
      : webGrantSheetView({
          payload,
          computers,
          sessions,
          ...(props.lastComputerId !== undefined ? { lastComputerId: props.lastComputerId } : {}),
          choices,
          passcode,
        });

  const onConnect = useCallback(() => {
    if (view === undefined || payload === undefined || view.target === undefined) return;
    const params = grantParamsOf(view, payload, choices);
    if (params === undefined) return;
    const computer = view.target.computer;
    target.current = computer.id;
    dispatch({ type: "connect", params, computerName: computer.name });
    // Decision 3: device authentication before every grant; a phone with no
    // passcode at all proceeds (the sheet said so).
    const project = computer.projectLabel ?? computer.name;
    void (
      passcode === "none" ? Promise.resolve(true) : authenticate(`Connect a browser to ${project}`)
    ).then((ok) => dispatch({ type: "auth", ok }));
  }, [view, payload, choices, passcode, authenticate]);

  // ONE RPC per `granting` state (a re-render with a new `grant` callback must
  // not send a second): the state object is the attempt's identity.
  const sent = useRef<object | undefined>(undefined);
  useEffect(() => {
    if (!shouldGrant(state) || state.name !== "granting" || target.current === undefined) return;
    if (sent.current === state) return;
    sent.current = state;
    grant(target.current, state.params).then(
      (result) => dispatch({ type: "result", result }),
      (error: unknown) => dispatch({ type: "error", error }),
    );
  }, [state, grant]);

  return (
    <ScrollView
      style={{ backgroundColor: palette.bg }}
      contentContainerStyle={styles.content}
      testID="connect-browser"
    >
      <View style={styles.header}>
        <Text style={[typography.title2, { color: palette.label }]}>Connect a browser</Text>
        <PillButton
          palette={palette}
          kind="quiet"
          label="Close"
          testID="connect-browser-close"
          onPress={props.onClose}
        />
      </View>
      {state.name === "scanning" ? (
        <View style={styles.block}>
          <Text style={[typography.body, { color: palette.sec }]}>
            Open tentacle in the browser and scan the code it shows. Only scan it here, in the app.
          </Text>
          {state.error ? (
            <Text
              testID="connect-browser-error"
              style={[typography.body, { color: palette.label }]}
            >
              {state.error}
            </Text>
          ) : null}
          {camera.view.message ? (
            <Text style={[typography.footnote, { color: palette.sec }]}>{camera.view.message}</Text>
          ) : null}
          {camera.view.scan === "none" ? null : (
            <PillButton
              palette={palette}
              label="Scan the browser's code"
              icon="qrcode.viewfinder"
              testID="connect-browser-scan"
              onPress={camera.onScan}
            />
          )}
        </View>
      ) : null}
      {view !== undefined &&
      (state.name === "confirm" || state.name === "authenticating" || state.name === "granting") ? (
        <WebGrantSheet
          palette={palette}
          view={view}
          {...(state.name === "confirm" && state.notice ? { notice: state.notice } : {})}
          busy={state.name !== "confirm"}
          onToggle={(which) =>
            setChoices((c) => {
              const { expanded: _open, ...rest } = c;
              return c.expanded === which ? rest : { ...rest, expanded: which };
            })
          }
          onComputer={(id) =>
            setChoices(({ expanded: _e, sessionId: _s, ...c }) => ({ ...c, computerId: id }))
          }
          onSession={(id) => setChoices(({ expanded: _e, ...c }) => ({ ...c, sessionId: id }))}
          onScope={(id) => setChoices((c) => ({ ...c, scope: id === "read" ? "read" : "chat" }))}
          onDuration={(id) =>
            setChoices((c) => ({ ...c, durationH: Number(id) as GrantDurationH }))
          }
          onConnect={onConnect}
          onCancel={props.onClose}
        />
      ) : null}
      {state.name === "granted" ? (
        <View style={styles.block} testID="connect-browser-granted">
          <Text style={[typography.headline, { color: palette.label }]}>
            {`${state.label} is connected to ${state.computerName}.`}
          </Text>
          <PillButton
            palette={palette}
            label="Done"
            testID="connect-browser-done"
            onPress={props.onClose}
          />
        </View>
      ) : null}
      {state.name === "failed" ? (
        <View style={styles.block} testID="connect-browser-failed">
          <Text style={[typography.body, { color: palette.label }]}>{state.message}</Text>
          <PillButton
            palette={palette}
            kind="secondary"
            label="Scan again"
            testID="connect-browser-rescan"
            onPress={() => dispatch({ type: "rescan" })}
          />
        </View>
      ) : null}
      {camera.scanning && state.name === "scanning" ? (
        <QrScanner
          palette={palette}
          purpose="web"
          onScanned={camera.onScanned}
          onMountError={camera.onMountError}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  block: { gap: 12 },
});

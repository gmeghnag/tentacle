/**
 * Connect a browser (docs/feat/web-grant-pairing.md §5): the in-app scanner
 * (never an OS deep link), then ONE confirm sheet. It WIRES only: the flow is
 * `web-grant-flow.ts`, the sheet is `web-grant-sheet.ts`, the camera is the
 * one `scanner.tsx` seam; the RPCs and device authentication are the App's
 * callbacks. Nothing about a grant is stored on the phone.
 */
import {
  type DeviceWebGrantParams,
  type DeviceWebGrantResult,
  type WebMailboxMessage,
  type WebPayload,
  encodeBase64Url,
} from "@tentacle/protocol";
import { type JSX, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { scannerOverlayVisible } from "../scanner-layout.ts";
import { QrScanner, usePairingCamera } from "../scanner.tsx";
import { type Palette, typography } from "../theme.ts";
import { PillButton } from "../ui/PillButton.tsx";
import { ScannerOverlay } from "../ui/ScannerOverlay.tsx";
import { Text } from "../ui/Text.tsx";
import { WebGrantSheet } from "../ui/WebGrantSheet.tsx";
import {
  INITIAL_WEB_GRANT_FLOW,
  shouldDeliver,
  shouldGrant,
  webGrantFlowReduce,
} from "../web-grant-flow.ts";
import {
  DEFAULT_CHOICES,
  type GrantDurationH,
  type SheetCardDelivery,
  type SheetChoices,
  type SheetComputer,
  type SheetSession,
  grantParamsOf,
  webGrantSheetView,
} from "../web-grant-sheet.ts";
import {
  type DepositOutcome,
  cardMessageOf,
  cardPlan,
  outcomeMessageOf,
  refusedMessageOf,
  sheetMailboxOf,
} from "../web-mailbox-send.ts";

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
  /** Seal `message` to the scanned browser and post it to its relay mailbox (never throws). */
  readonly deposit: (payload: WebPayload, message: WebMailboxMessage) => Promise<DepositOutcome>;
  /** Withdraw a grant the browser never received (decision 5). */
  readonly revoke: (computerId: string, grantId: string) => Promise<unknown>;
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
  // The card's delivery, per scanned code: `sentCard` = the computer whose card
  // was posted last, so a re-render never re-sends and a switch sends anew.
  // `mailbox` names its computer and code: the sheet ignores it for any other.
  const [mailbox, setMailbox] = useState<SheetCardDelivery | undefined>(undefined);
  const sentCard = useRef<{ payload: WebPayload; computerId: string } | undefined>(undefined);
  const depositRef = useRef(props.deposit);
  depositRef.current = props.deposit;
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
          mailbox,
        });

  const cardComputer = view?.cardComputer;
  useEffect(() => {
    if (payload === undefined || cardComputer === undefined) return;
    const last = sentCard.current;
    const sent = last !== undefined && last.payload === payload ? last.computerId : undefined;
    const computer = cardPlan({ cardComputer }, sent);
    const card = computer === undefined ? undefined : cardMessageOf(computer);
    if (computer === undefined || card === undefined) return;
    const attempt = { payload, computerId: computer.id };
    sentCard.current = attempt;
    const delivery = { computerId: computer.id, rv: encodeBase64Url(payload.rendezvous) };
    setMailbox({ ...delivery, status: "sending" });
    void depositRef.current(payload, card).then((outcome) => {
      // A later card (a switch, a new scan) owns the sheet's state now.
      if (sentCard.current === attempt)
        setMailbox({ ...delivery, status: sheetMailboxOf(outcome) });
    });
  }, [payload, cardComputer]);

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
    const attemptPayload = state.payload;
    grant(target.current, state.params).then(
      (result) => {
        if (result.status === "refused") {
          // Best effort: the browser learns it was refused instead of waiting out its TTL.
          void depositRef.current(attemptPayload, refusedMessageOf(result.reason));
        }
        dispatch({ type: "result", result });
      },
      (error: unknown) => dispatch({ type: "error", error }),
    );
  }, [state, grant]);

  // ONE outcome deposit per `delivering` state: the browser gets the grant, or
  // the flow fails and the grant is withdrawn (decision 5: no orphan grant).
  const computersRef = useRef(computers);
  computersRef.current = computers;
  const delivered = useRef<object | undefined>(undefined);
  useEffect(() => {
    if (!shouldDeliver(state) || state.name !== "delivering") return;
    if (delivered.current === state) return;
    delivered.current = state;
    const computer = computersRef.current.find((c) => c.id === target.current);
    const message =
      computer === undefined
        ? undefined
        : outcomeMessageOf(computer, state.params, {
            status: "granted",
            grantId: state.grantId,
            expiresAt: state.expiresAt,
          });
    if (message === undefined) {
      dispatch({ type: "outcome", delivered: false });
      return;
    }
    void depositRef
      .current(state.payload, message)
      .then((outcome) => dispatch({ type: "outcome", delivered: outcome === "delivered" }));
  }, [state]);

  // ONE revoke per failed-undelivered state.
  const revokeRef = useRef(props.revoke);
  revokeRef.current = props.revoke;
  const revoked = useRef<object | undefined>(undefined);
  useEffect(() => {
    if (state.name !== "failed" || state.revoke === undefined || target.current === undefined) {
      return;
    }
    if (revoked.current === state) return;
    revoked.current = state;
    revokeRef.current(target.current, state.revoke).then(
      (result) =>
        dispatch({
          type: "revoked",
          ok: (result as { revoked?: unknown } | undefined)?.revoked !== false,
        }),
      () => dispatch({ type: "revoked", ok: false }),
    );
  }, [state]);

  /** Cancel: tell the browser (best effort) once it holds a card, then close. */
  const onCancel = useCallback(() => {
    if (payload !== undefined && sentCard.current?.payload === payload) {
      void depositRef.current(payload, refusedMessageOf("cancelled"));
    }
    props.onClose();
  }, [payload, props.onClose]);

  return (
    <View style={styles.root}>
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
              Open tentacle in the browser and scan the code it shows. Only scan it here, in the
              app.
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
              <Text style={[typography.footnote, { color: palette.sec }]}>
                {camera.view.message}
              </Text>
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
        (state.name === "confirm" ||
          state.name === "authenticating" ||
          state.name === "granting" ||
          state.name === "delivering") ? (
          <WebGrantSheet
            palette={palette}
            view={view}
            {...((state.name === "confirm" || state.name === "delivering") &&
            state.notice !== undefined
              ? { notice: state.notice }
              : {})}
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
            onScope={(id) =>
              setChoices((c) =>
                id === "read"
                  ? { ...c, scope: "read", autoAccept: false }
                  : { ...c, scope: "chat" },
              )
            }
            onDuration={(id) =>
              setChoices((c) => ({ ...c, durationH: Number(id) as GrantDurationH }))
            }
            onAutoAccept={(on) => setChoices((c) => ({ ...c, autoAccept: on }))}
            onConnect={onConnect}
            onCancel={onCancel}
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
      </ScrollView>
      {scannerOverlayVisible(camera.scanning, state.name) ? (
        <ScannerOverlay
          palette={palette}
          testID="connect-browser-scanner"
          closeTestID="connect-browser-scan-close"
          stop={camera.stop}
        >
          <QrScanner
            palette={palette}
            purpose="web"
            onScanned={camera.onScanned}
            onMountError={camera.onMountError}
          />
        </ScannerOverlay>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, gap: 16 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  block: { gap: 12 },
});

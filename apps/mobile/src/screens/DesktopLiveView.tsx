/**
 * The leased window's live picture (docs/feat/live-lv1d.md): a dumb mount of
 * `desktop-live-page.ts` in a WebView. It forwards the page's validated
 * messages to the banner, injects the Mac's answer once per attempt, and
 * reports the WebView's own failures. It holds no lease id and decides nothing.
 *
 * testID: `desktop-banner-live`.
 */
import { type JSX, useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { DesktopLiveEvent, DesktopLiveView as LiveView } from "../desktop-live-attempt.ts";
import { answerScript, liveReceiverHtml, parseLiveMessage } from "../desktop-live-page.ts";

export interface DesktopLiveViewProps {
  readonly view: LiveView;
  readonly height: number;
  readonly label: string;
  readonly actions: {
    liveOffer(attempt: number, sdp: string): void;
    liveEvent(attempt: number, event: DesktopLiveEvent): void;
  };
  /** The window view names its own; default: the banner's. */
  readonly testID?: string;
}

export function DesktopLiveView({
  view,
  height,
  label,
  actions,
  testID = "desktop-banner-live",
}: DesktopLiveViewProps): JSX.Element {
  const web = useRef<WebView<object> | null>(null);
  // LV4: the page gathers with our relay's servers; the banner keeps the SAME
  // array for an attempt (mounted only once known), so the page loads once per attempt.
  const iceServers = view.iceServers;
  const html = useMemo(() => liveReceiverHtml(iceServers), [iceServers]);
  const applied = useRef(-1);
  const attempt = view.attempt;
  const answer = view.answer;

  useEffect(() => {
    if (answer === null || answer.attempt !== attempt || applied.current === answer.attempt) return;
    applied.current = answer.attempt;
    web.current?.injectJavaScript(answerScript(answer.sdp));
  }, [answer, attempt]);

  const fail = () => actions.liveEvent(attempt, { t: "error", code: "webview" });
  const onMessage = (event: WebViewMessageEvent) => {
    const message = parseLiveMessage(event.nativeEvent.data);
    if (message === null) return;
    if (message.t === "offer") actions.liveOffer(attempt, message.sdp);
    else actions.liveEvent(attempt, message);
  };
  // The height is the BOX's: the WebView puts `style` on its inner native view, under
  // a root that is `flex: 1`, so a height given to it is laid out 0 points high.
  return (
    <View style={[styles.box, { height }]}>
      <WebView
        ref={web}
        testID={testID}
        accessibilityLabel={label}
        style={styles.web}
        source={{ html, baseUrl: "about:blank" }}
        originWhitelist={[]}
        onShouldStartLoadWithRequest={(request: { url: string }) => request.url === "about:blank"}
        onMessage={onMessage}
        onError={fail}
        onHttpError={fail}
        onContentProcessDidTerminate={fail}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        javaScriptEnabled
        scrollEnabled={false}
        bounces={false}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: "100%", overflow: "hidden" },
  web: { flex: 1, backgroundColor: "transparent" },
});

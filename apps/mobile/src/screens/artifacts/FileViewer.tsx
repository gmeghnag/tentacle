/**
 * The FILE viewer (docs/feat/model-artifacts.md D9; docs/feat/session-video.md
 * SV2): the same isolated WebView, pointed at the verified cached file, scripts
 * OFF — WKWebView renders a PDF natively (continuous scroll) and a video or an
 * audio clip with the platform's own player controls (VoiceOver, AirPlay,
 * scrubbing), so no PDF or video module is needed. The predicate allows exactly
 * that one file uri; no bridge, no injected script.
 */
import type { JSX } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { fileViewerProps, navigationPredicate, webViewParts } from "../../artifact-viewer.ts";

export interface FileViewerProps {
  /** `file:` uri of the cached, sha-verified copy. */
  readonly fileUri: string;
  /** The e2e handle: `artifact-pdf-viewer` / `artifact-media-viewer`. */
  readonly testID: string;
}

export function FileViewer({ fileUri, testID }: FileViewerProps): JSX.Element {
  const data = fileViewerProps(fileUri);
  const { source, flags } = webViewParts(data);
  const allow = navigationPredicate(data);
  return (
    <View style={styles.fill} testID={testID}>
      <WebView
        testID="artifact-webview"
        style={styles.fill}
        source={source}
        {...flags}
        originWhitelist={[...flags.originWhitelist]}
        onShouldStartLoadWithRequest={(request) => allow(request.url)}
      />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

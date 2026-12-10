/**
 * The ONE hidden scene3d poster renderer of a session screen
 * (docs/feat/scene3d-phone-viewer.md): our generated viewer page (three.js +
 * driver) under `artifactCsp()`, offline. Its messages go straight to the
 * service, which accepts them only through `parseScene3dReply`. It draws nothing
 * on screen: the rows show the PNG posters it returns.
 *
 * A dumb mount: `scene3d-render-service.ts` decides what is asked and when.
 */
import { scene3dPageStamp } from "@tentacle/core";
import { type JSX, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { navigationPredicate, webViewParts } from "../../artifact-viewer.ts";
import { scene3dViewerProps } from "../../scene3d-display.ts";
import { loadScene3dPage, scene3dRenderService } from "../../scene3d-render-expo.ts";

export function Scene3dPosterRenderer(): JSX.Element | null {
  const [page, setPage] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const view = useRef<WebView<object> | null>(null);
  const detach = useRef<(() => void) | null>(null);

  useEffect(() => {
    let live = true;
    loadScene3dPage().then(
      (html) => live && setPage(html),
      () => live && scene3dRenderService.unavailable(),
    );
    return () => {
      live = false;
      detach.current?.();
      detach.current = null;
    };
  }, []);

  if (page === null) return null;
  const data = scene3dViewerProps(page);
  const { source, flags } = webViewParts(data);
  const allow = navigationPredicate(data);
  const stamp = scene3dPageStamp(page);
  const reload = () => {
    detach.current?.();
    detach.current = null;
    setGeneration((n) => n + 1);
  };
  const attach = () => {
    detach.current?.();
    detach.current = scene3dRenderService.attach(
      { inject: (script) => view.current?.injectJavaScript(script), reload },
      stamp,
    );
  };
  return (
    <View
      style={styles.hidden}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        key={`scene3d-renderer-${generation}`}
        ref={view}
        testID="scene3d-renderer"
        style={styles.fill}
        onLoadEnd={attach}
        onMessage={(event: WebViewMessageEvent) =>
          scene3dRenderService.receive(event.nativeEvent.data)
        }
        onContentProcessDidTerminate={() => scene3dRenderService.terminated()}
        onError={() => scene3dRenderService.unavailable()}
        source={source}
        {...flags}
        originWhitelist={[...flags.originWhitelist]}
        onShouldStartLoadWithRequest={(request: { url: string }) => allow(request.url)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Never seen, never touched; the poster's size is the page's canvas, not this view.
  hidden: { position: "absolute", left: 0, top: 0, width: 64, height: 64, opacity: 0 },
  fill: { flex: 1 },
});

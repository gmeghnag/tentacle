/**
 * The scene3d poster service's native half (docs/feat/scene3d-phone-viewer.md):
 * the app-wide service with its file store (`Paths.cache/scene3d/`), and the
 * viewer page loaded from the bundled asset. No decisions here —
 * `scene3d-render-service.ts` owns them.
 */
import { File, Paths } from "expo-file-system";
import { Image } from "react-native";
import { createScene3dCache } from "./scene3d-cache.ts";
import { type Scene3dFileStore, createScene3dRenderService } from "./scene3d-render-service.ts";

const store: Scene3dFileStore = {
  async read(path) {
    const file = new File(Paths.cache, path);
    return file.exists ? file.uri : null;
  },
  async write(path, png) {
    const file = new File(Paths.cache, path);
    file.create({ intermediates: true, overwrite: true });
    file.write(png);
    return file.uri;
  },
};

/** One service for the app: every scene row and the one hidden renderer share it. */
export const scene3dRenderService = createScene3dRenderService({
  cache: createScene3dCache(),
  files: store,
});

let page: Promise<string> | null = null;

/**
 * The generated viewer page (`assets/scene3d/renderer.html`, a Metro asset).
 * Read once; a failed read is retried on the next call.
 */
export function loadScene3dPage(): Promise<string> {
  if (page === null) {
    const asset = Image.resolveAssetSource(require("../assets/scene3d/renderer.html"));
    if (asset === undefined) return Promise.reject(new Error("scene3d viewer asset missing"));
    page = fetch(asset.uri)
      .then((response) => response.text())
      .catch((error: unknown) => {
        page = null;
        throw error;
      });
  }
  return page;
}

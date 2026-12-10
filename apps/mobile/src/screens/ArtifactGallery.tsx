import type { ArtifactMeta } from "@tentacle/protocol";
import type { ArtifactKind } from "@tentacle/protocol";
/**
 * The artifacts gallery (docs/feat/model-artifacts.md D9): this session's
 * artifacts, newest first, under day headings, with the "new" mark the Session
 * info row counts.
 *
 * It holds NO handle and dials nothing: a second `RemoteSession` of one id steals
 * the session screen's stream, so this screen READS what that screen published on
 * the session's feed (`ARTIFACT_FEEDS`) and asks it for a refresh on mount. Every
 * decision — the rows, the order, the days, the unseen count — is
 * `artifact-gallery.ts`'s; every card's words are `@tentacle/core`'s; the list ↔
 * grid look, its sizes and each kind's symbol are `gallery-layout.ts`'s, and a
 * chart tile's drawing is `chart-thumb.ts`'s (docs/feat/mobile-gallery-polish.md);
 * a scene tile's poster job is `scene3d-thumb.ts`'s (docs/feat/scene3d-gallery.md).
 * What is here is the mapping to elements and the two seen marks.
 */
import {
  type JSX,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  FlatList,
  Image,
  PixelRatio,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { AppLogField } from "../app-log.ts";
import { ARTIFACT_FEEDS, type ArtifactSnapshot } from "../artifact-feed.ts";
import {
  CHART_FILTER_LABEL,
  type GalleryItem,
  deviceOffset,
  galleryItemFor,
  galleryKindCount,
  gallerySummary,
  galleryView,
  viewerCloseTarget,
} from "../artifact-gallery.ts";
import { ARTIFACT_SEEN } from "../artifact-seen-expo.ts";
import {
  markArtifactOpened,
  markGalleryOpened,
  seenFor,
  sessionKey,
} from "../artifact-seen-store.ts";
import { chartScheme, wantsChartThumbnail } from "../chart-row.ts";
import {
  type ChartThumbGeometry,
  type TileBox,
  chartThumbAt,
  chartThumbGeometry,
} from "../chart-thumb.ts";
import {
  GRID_GAP,
  type GalleryLayout,
  LIST_ROW_PADDING,
  LIST_TILE,
  gridCell,
  gridRows,
  kindSymbol,
  kindSymbolSize,
  layoutToggle,
  otherLayout,
} from "../gallery-layout.ts";
import { GALLERY_SETTINGS } from "../gallery-settings-expo.ts";
import { OFFLINE } from "../phone-wording.ts";
import { scene3dRenderService } from "../scene3d-render-expo.ts";
import type { Scene3dPosterJob } from "../scene3d-render-service.ts";
import { scene3dThumbJob, scene3dThumbMetas, wantsScene3dThumbnail } from "../scene3d-thumb.ts";
import { DENSE_FONT_SCALE, type Palette, radius, space, typography } from "../theme.ts";
import { Icon } from "../ui/Icon.tsx";
import { ScreenHeader } from "../ui/ScreenHeader.tsx";
import { Text } from "../ui/Text.tsx";
import { ChartThumbnail } from "../ui/chart/ChartThumbnail.tsx";
import { useChartLabels } from "../ui/chart/useChartLabels.ts";
import { Scene3dPosterRenderer } from "../ui/scene3d/Scene3dPosterRenderer.tsx";
import { ArtifactViewerModal, type ReadBytes } from "./artifacts/ArtifactViewerModal.tsx";

/** The list tile's box (the tile is a fixed square: a thumbnail never moves the row). */
const LIST_BOX: TileBox = { width: LIST_TILE, height: LIST_TILE };
/** A grid cell's chart drawing: the cell less a margin, and room for the title below. */
const GRID_MARGIN = 14;
const GRID_LABEL = 18;

/** The `Charts` chip's test id (the e2e flow and this file's wiring test agree on it). */
const GRAFICI_CHIP = "artifact-gallery-chip-charts";

/** The device's language, for a chart's numbers and dates (as the transcript row does). */
function deviceLocale(): string {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}
export interface ArtifactGalleryScreenProps {
  readonly palette: Palette;
  readonly computerId: string;
  readonly sessionId: string;
  readonly title: string;
  /** A transcript card's artifact id: open its viewer at once. */
  readonly open?: string;
  /** The session was in the Archived section: its bytes need an explicit reopen. */
  readonly archived: boolean;
  readonly onBack: () => void;
  readonly onLink: (href: string) => void;
  readonly onShare?: (fileUri: string) => void;
  /** A viewer that threw while drawing (its log fields: class only, never the message). */
  readonly onRenderError?: (fields: Record<string, AppLogField>) => void;
}

/** What the screen says when it has no rows to show, and why. */
function emptyWords(snapshot: ArtifactSnapshot, archived: boolean): string {
  if (snapshot.phase === "unsupported") {
    return "Needs a newer tentacle on this computer";
  }
  if (snapshot.phase === "loading") {
    return "Loading…";
  }
  if (snapshot.phase === "offline") {
    return OFFLINE;
  }
  if (snapshot.phase === "error") {
    return "Couldn't load the artifacts";
  }
  // `ready` with nothing in it: an archived session's bytes need a reopen (the
  // serve daemon's own rule), so the words say what to do instead of "none".
  return archived ? "Reopen to view" : "No artifacts yet";
}

export function ArtifactGalleryScreen(props: ArtifactGalleryScreenProps): JSX.Element {
  const { palette, computerId, sessionId, archived } = props;
  const insets = useSafeAreaInsets();
  // The Charts setting (docs/feat/mobile-chart-labels.md D7): the viewer's
  // full-screen chart lays out the way the transcript does. One listener, here.
  const chartLabels = useChartLabels();
  const feed = useMemo(() => ARTIFACT_FEEDS.feed(computerId, sessionId), [computerId, sessionId]);
  // The bytes come from the OWNER of the handle, published on the same feed (a
  // second `RemoteSession` of one id would steal its stream). Absent (the
  // session screen is gone) the viewer says so instead of blanking.
  const readBytes = useCallback<ReadBytes>(
    (meta, options) => {
      const reader = feed.read();
      return reader === undefined
        ? Promise.reject(new Error("no artifact reader: open the session first"))
        : reader(meta, options);
    },
    [feed],
  );
  const [snapshot, setSnapshot] = useState<ArtifactSnapshot>(() => feed.current());
  const [open, setOpen] = useState<{ meta: ArtifactMeta; versions: number } | null>(null);
  const [seenVersion, setSeenVersion] = useState(0);
  // The `Charts` chip (C8): `undefined` = every kind, which is the default — a
  // filter that had to be cleared would hide an artifact from someone who never
  // asked for it. The chip is offered only when there IS a chart.
  const [only, setOnly] = useState<ArtifactKind | undefined>(undefined);
  const key = sessionKey(computerId, sessionId);
  const seen = seenFor(ARTIFACT_SEEN.current(), key);
  // `galleryView` is pure and its inputs are small: computed per render rather
  // than memoised on a value object that would change identity anyway.
  const now = Date.now();
  const view = galleryView(snapshot.list, seen, now, "", only, deviceOffset);
  const chartCount = galleryKindCount(snapshot.list, "chart");
  // The tiles' layouts, by sha256: one fetch per version, and only for an
  // artifact `wantsChartThumbnail` says may be drawn (`chart-row.ts`: the kind
  // and the 64 KiB cap — the same cap the validator enforces).
  // Keyed by scheme + sha256: a light tile is not redrawn dark by itself.
  const [thumbs, setThumbs] = useState<ReadonlyMap<string, ChartThumbGeometry>>(() => new Map());
  const inFlight = useRef(new Set<string>());
  const window = useWindowDimensions();
  const scheme = chartScheme(palette);
  const thumbKey = (sha256: string) => `${scheme}:${sha256}`;
  // The list ↔ grid look (mockup 7 A/B), remembered on this device.
  const [layout, setLayout] = useState<GalleryLayout>(() => GALLERY_SETTINGS.current().layout);
  useEffect(() => {
    const off = GALLERY_SETTINGS.subscribe((next) => setLayout(next.layout));
    void GALLERY_SETTINGS.load();
    return off;
  }, []);
  const toggle = layoutToggle(layout);
  const cell = gridCell(window.width);
  const gridBox: TileBox = {
    width: Math.max(0, cell - 2 * GRID_MARGIN),
    height: Math.max(0, cell - 2 * GRID_MARGIN - GRID_LABEL),
  };

  useEffect(() => {
    for (const meta of snapshot.list) {
      const key = `${scheme}:${meta.sha256}`;
      if (!wantsChartThumbnail(meta) || inFlight.current.has(key)) {
        continue;
      }
      inFlight.current.add(key);
      void readBytes(meta).then(
        (bytes) => {
          const drawn = chartThumbGeometry(meta, bytes, {
            fontScale: window.fontScale,
            locale: deviceLocale(),
            palette,
          });
          // A spec this build cannot draw (a pod's forgery, a newer spec) lays
          // out nothing: the tile keeps its kind's symbol, never a blank box.
          if (drawn !== null) {
            setThumbs((prev) => new Map(prev).set(key, drawn));
          }
        },
        () => {
          // An unreadable version keeps its glyph: the row still opens, and the
          // viewer says what went wrong there (never a second error here).
        },
      );
    }
  }, [snapshot.list, readBytes, palette, scheme, window.fontScale]);

  // A scene's tile (docs/feat/scene3d-gallery.md): its poster job, by look, box,
  // scheme and sha256 — the base preset drawn at the tile's own box. Only the 32
  // newest scenes (`scene3dThumbMetas`: the poster LRU's size); the rest keep
  // the symbol. The job's bytes are re-validated in `scene3dThumbJob`.
  const [posters, setPosters] = useState<ReadonlyMap<string, Scene3dPosterJob>>(() => new Map());
  const posterBox = layout === "grid" ? gridBox : LIST_BOX;
  const posterKey = (sha256: string) =>
    `${layout}:${posterBox.width}x${posterBox.height}:${scheme}:${sha256}`;
  const posterInFlight = useRef(new Set<string>());
  useEffect(() => {
    const box = { width: posterBox.width, height: posterBox.height };
    for (const meta of scene3dThumbMetas(snapshot.list)) {
      const key = `${layout}:${box.width}x${box.height}:${scheme}:${meta.sha256}`;
      if (posterInFlight.current.has(key)) continue;
      posterInFlight.current.add(key);
      void readBytes(meta).then(
        (bytes) => {
          const job = scene3dThumbJob(meta, bytes, {
            box,
            pixelRatio: PixelRatio.get(),
            palette,
            background: palette.code,
          });
          // Not a scene this build draws (forged, newer): the tile keeps the cube.
          if (job !== null) setPosters((prev) => new Map(prev).set(key, job));
        },
        () => {
          // Unreadable (the session screen is gone): the cube, and the viewer
          // says what went wrong when opened.
        },
      );
    }
  }, [snapshot.list, readBytes, palette, scheme, layout, posterBox.width, posterBox.height]);
  // The gallery's OWN hidden renderer, only while it lists a scene: the session
  // screen's is covered by this one (an off-window page), and the service's
  // port stack hands the queue back to it when this screen leaves.
  const drawsScenes = snapshot.list.some(wantsScene3dThumbnail);

  useEffect(() => {
    const off = feed.subscribe(setSnapshot);
    // The screen that owns the handle re-reads: this one cannot (no second session).
    feed.requestRefresh();
    return off;
  }, [feed]);

  // Opening the gallery is "I have seen what it lists" (the seen record's rule).
  useEffect(() => {
    if (seenVersion > 0) {
      return;
    }
    setSeenVersion(1);
    void ARTIFACT_SEEN.set({
      ...ARTIFACT_SEEN.current(),
      [key]: markGalleryOpened(seenFor(ARTIFACT_SEEN.current(), key), now),
    }).catch(() => {
      // A newer build's record on this phone: nothing is marked, nothing is lost.
    });
  }, [key, now, seenVersion]);

  // Whether the open viewer came from a transcript card (closing it goes back).
  const fromCard = useRef(false);
  const openArtifact = useCallback(
    (item: GalleryItem, card = false) => {
      fromCard.current = card;
      setOpen({ meta: item.newest, versions: item.versions });
      const current = seenFor(ARTIFACT_SEEN.current(), key);
      void ARTIFACT_SEEN.set({
        ...ARTIFACT_SEEN.current(),
        [key]: markArtifactOpened(current, item.newest.sha256),
      }).catch(() => {});
    },
    [key],
  );

  // A transcript card's artifact (`open`): its viewer opens once, as soon as its
  // row is listed (the list may still be loading on the first render).
  const wanted = useRef(props.open);
  const target = galleryItemFor(view, wanted.current);
  useEffect(() => {
    if (target !== null) {
      wanted.current = undefined;
      openArtifact(target, true);
    }
  }, [target, openArtifact]);

  const listable = snapshot.phase === "ready" && !view.empty;
  return (
    <View style={[styles.root, { backgroundColor: palette.page }]} testID="artifact-gallery">
      <ScreenHeader
        palette={palette}
        title="Artifacts"
        subtitle={props.title}
        left={
          <Pressable
            testID="artifact-gallery-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={8}
            onPress={props.onBack}
          >
            <Icon name="xmark" color={palette.label} size={18} />
          </Pressable>
        }
        right={
          // The look toggle (mockup 7): it shows the look a tap switches TO.
          // A failed save still switches the look for this run (the holder's rule).
          <Pressable
            testID="artifact-gallery-layout"
            accessibilityRole="button"
            accessibilityLabel={toggle.label}
            hitSlop={12}
            onPress={() => {
              void GALLERY_SETTINGS.set({ layout: otherLayout(layout) }).catch(() => {});
            }}
          >
            <Icon name={toggle.icon} color={palette.label} size={20} weight="light" />
          </Pressable>
        }
      />
      <Text
        testID="artifact-gallery-summary"
        maxFontSizeMultiplier={DENSE_FONT_SCALE}
        style={[typography.footnote, styles.summary, { color: palette.sec }]}
      >
        {gallerySummary(view)}
      </Text>
      {chartCount === 0 ? null : (
        // The `Charts` chip (C8): it narrows the SAME list (`galleryView`'s
        // `only`), never a second view, and is offered only when there is a
        // chart — a chip whose only outcome is "no match" is not a control.
        <Pressable
          testID={GRAFICI_CHIP}
          accessibilityRole="button"
          accessibilityState={{ selected: only === "chart" }}
          onPress={() => setOnly(only === "chart" ? undefined : "chart")}
          style={[
            styles.chip,
            {
              backgroundColor: only === "chart" ? palette.accent : palette.code,
              borderColor: palette.sep,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={DENSE_FONT_SCALE}
            style={[typography.caption, { color: only === "chart" ? palette.page : palette.label }]}
          >
            {`${CHART_FILTER_LABEL} · ${chartCount}`}
          </Text>
        </Pressable>
      )}
      {listable ? (
        <FlatList
          testID="artifact-gallery-list"
          data={view.sections}
          keyExtractor={(section) => section.day}
          contentContainerStyle={{ paddingBottom: insets.bottom + space.inset }}
          renderItem={({ item: section }) =>
            layout === "grid" ? (
              <View>
                <Text
                  maxFontSizeMultiplier={DENSE_FONT_SCALE}
                  style={[typography.caption, styles.day, styles.gridDay, { color: palette.sec }]}
                >
                  {section.day}
                </Text>
                {gridRows(section.items).map((row) => (
                  <View key={row[0]?.key} style={styles.gridRow}>
                    {row.map((item) => (
                      <Pressable
                        key={item.key}
                        testID={`artifact-gallery-cell-${item.key}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.card.title}, ${item.card.line2}`}
                        onPress={() => openArtifact(item)}
                        style={[
                          styles.cell,
                          { width: cell, height: cell, backgroundColor: palette.code },
                        ]}
                      >
                        <View style={[styles.cellArt, { height: cell - GRID_LABEL }]}>
                          <GalleryTile
                            item={item}
                            geometry={thumbs.get(thumbKey(item.newest.sha256))}
                            poster={posters.get(posterKey(item.newest.sha256))}
                            box={gridBox}
                            palette={palette}
                          />
                        </View>
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={DENSE_FONT_SCALE}
                          style={[typography.caption, styles.cellLabel, { color: palette.label }]}
                        >
                          {item.card.title}
                        </Text>
                        {item.unseen ? (
                          <View
                            testID={`artifact-gallery-new-${item.key}`}
                            style={[styles.newDot, styles.cellDot]}
                          />
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                ))}
              </View>
            ) : (
              <View style={styles.section}>
                <Text
                  maxFontSizeMultiplier={DENSE_FONT_SCALE}
                  style={[typography.caption, styles.day, { color: palette.sec }]}
                >
                  {section.day}
                </Text>
                {section.items.map((item) => (
                  <Pressable
                    key={item.key}
                    testID={`artifact-gallery-row-${item.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.card.title}, ${item.card.line2}`}
                    onPress={() => openArtifact(item)}
                    style={[styles.row, { borderBottomColor: palette.sep }]}
                  >
                    <View
                      style={[
                        styles.tile,
                        { backgroundColor: palette.code, borderColor: palette.sep },
                      ]}
                    >
                      <GalleryTile
                        item={item}
                        geometry={thumbs.get(thumbKey(item.newest.sha256))}
                        poster={posters.get(posterKey(item.newest.sha256))}
                        box={LIST_BOX}
                        palette={palette}
                      />
                    </View>
                    <View style={styles.body}>
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={DENSE_FONT_SCALE}
                        style={[typography.subhead, { color: palette.label }]}
                      >
                        {item.card.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={DENSE_FONT_SCALE}
                        style={[typography.footnote, { color: palette.sec }]}
                      >
                        {item.versions > 1
                          ? `${item.card.line2} · ${item.versions} versions`
                          : item.card.line2}
                      </Text>
                    </View>
                    {item.unseen ? (
                      <View testID={`artifact-gallery-new-${item.key}`} style={styles.newDot} />
                    ) : null}
                    <Text style={[typography.footnote, { color: palette.sec }]}>{item.time}</Text>
                  </Pressable>
                ))}
              </View>
            )
          }
        />
      ) : (
        <View style={styles.center}>
          <Text
            testID="artifact-gallery-empty"
            style={[typography.subhead, styles.empty, { color: palette.sec }]}
          >
            {emptyWords(snapshot, archived)}
          </Text>
        </View>
      )}
      {drawsScenes ? <Scene3dPosterRenderer /> : null}
      {open === null ? null : (
        <ArtifactViewerModal
          palette={palette}
          computerId={computerId}
          meta={open.meta}
          versions={open.versions}
          readBytes={readBytes}
          chartLabels={chartLabels}
          onClose={() =>
            viewerCloseTarget({ fromCard: fromCard.current }) === "back"
              ? props.onBack()
              : setOpen(null)
          }
          onLink={props.onLink}
          {...(props.onShare === undefined ? {} : { onShare: props.onShare })}
          {...(props.onRenderError === undefined ? {} : { onRenderError: props.onRenderError })}
        />
      )}
    </View>
  );
}

/**
 * One tile's art: the chart drawn at `box` when `chartThumbAt` says it is legible
 * there, else the kind's thin symbol (a chart not yet read, not drawable, or too
 * dense for the box; every other kind). Render only.
 */
function GalleryTile(props: {
  readonly item: GalleryItem;
  readonly geometry: ChartThumbGeometry | undefined;
  /** A scene's poster job (`scene3dThumbJob`); absent → the symbol. */
  readonly poster: Scene3dPosterJob | undefined;
  readonly box: TileBox;
  readonly palette: Palette;
}): JSX.Element {
  const { item, geometry, poster, box, palette } = props;
  if (poster !== undefined) {
    return <ScenePosterTile item={item} job={poster} box={box} palette={palette} />;
  }
  const thumb = geometry === undefined ? null : chartThumbAt(geometry, box);
  return thumb === null ? (
    <Icon
      name={kindSymbol(item.card.kind)}
      color={palette.sec}
      size={kindSymbolSize(Math.min(box.width, box.height))}
      weight="light"
    />
  ) : (
    // The drawn tile (C8): the marks alone, from the artifact's own spec bytes,
    // re-validated by `chartThumbView` inside `chartThumbGeometry`.
    <ChartThumbnail thumb={thumb} testID={`artifact-gallery-thumb-${item.key}`} />
  );
}

/**
 * A scene's tile: its poster filling the art box once the service drew it, else
 * the `cube` symbol (loading, failed — never a blank box, never a spinner in a
 * small tile). The `Scene3dBlock` pattern: subscribe by key, ask on mount.
 */
function ScenePosterTile(props: {
  readonly item: GalleryItem;
  readonly job: Scene3dPosterJob;
  readonly box: TileBox;
  readonly palette: Palette;
}): JSX.Element {
  const { item, job, box, palette } = props;
  const state = useSyncExternalStore(
    (listener) => scene3dRenderService.subscribe(job.key, listener),
    () => scene3dRenderService.state(job.key),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the job's key is its identity
  useEffect(() => {
    scene3dRenderService.request(job);
  }, [job.key]);
  return state?.status === "done" ? (
    <Image
      testID={`artifact-gallery-thumb-${item.key}`}
      source={{ uri: state.uri }}
      style={{ width: box.width, height: box.height }}
      accessibilityIgnoresInvertColors
    />
  ) : (
    <Icon
      name={kindSymbol(item.card.kind)}
      color={palette.sec}
      size={kindSymbolSize(Math.min(box.width, box.height))}
      weight="light"
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  summary: { paddingHorizontal: space.inset, paddingBottom: 8 },
  section: { paddingHorizontal: space.inset },
  day: { paddingTop: 12, paddingBottom: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: LIST_ROW_PADDING,
    minHeight: LIST_TILE + 2 * LIST_ROW_PADDING,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  // A fixed square, clipped: the symbol and the drawing share the box, so a
  // thumbnail arriving never moves the row, and nothing drawn leaves the tile.
  tile: {
    width: LIST_TILE,
    height: LIST_TILE,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  gridDay: { paddingHorizontal: space.inset },
  gridRow: { flexDirection: "row", gap: GRID_GAP, marginBottom: GRID_GAP },
  cell: { overflow: "hidden" },
  cellArt: { alignItems: "center", justifyContent: "center", paddingTop: GRID_LABEL / 2 },
  cellLabel: { position: "absolute", left: 6, right: 6, bottom: 5 },
  cellDot: { position: "absolute", top: 6, right: 6 },
  chip: {
    alignSelf: "flex-start",
    marginHorizontal: space.inset,
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.tile,
    borderWidth: StyleSheet.hairlineWidth,
  },
  body: { flex: 1, gap: 2 },
  newDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#4C8DFF",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  empty: { textAlign: "center" },
});

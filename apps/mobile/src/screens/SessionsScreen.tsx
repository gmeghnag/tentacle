/**
 * `Sessions` — one computer's sessions (mockup `Sessions`, restyled to E2 bands by
 * S4 of docs/feat/mobile-chrome.md): a large title with a thin back button, a
 * search field, then Running / Idle / Archived — one full-width `BandSection` per
 * section. A dumb renderer over `viewModel` and `session-groups.ts` (the logic
 * lives in `session-list.ts` / `session-list-controller.ts` / `session-groups.ts`,
 * AGENTS §7): it maps a precomputed view-model to elements and owns only the look.
 * Under the list, pinned, a bar with the drawer's New session pill
 * (docs/feat/mobile-project-new-session.md); what it shows and what a tap does are
 * decided in `project-new-session.ts`.
 *
 * Every daemon string (`title`) is rendered as plain `Text` — never a link, never
 * markdown — because the daemon may be a pod, which is not trusted.
 *
 * testIDs (the flows' contract): `sessions-list`, `section-active` (wraps Running
 * and Idle), `section-archived`, `session-<id>`, `sessions-loading`,
 * `sessions-error`, `sessions-retry`, `sessions-empty`, `sessions-stale`,
 * `sessions-more`, `sessions-search`, `sessions-back`, `sessions-new-bar`,
 * `sessions-new`, `sessions-new-reason`, `sessions-new-error`; the swipe
 * (docs/feat/sessions-swipe.md): `session-<id>-archive`, `session-<id>-unarchive`,
 * `session-<id>-delete`, `section-archived-toggle`, `sessions-delete-confirm`,
 * `sessions-archive-confirm`, `sessions-confirm-cancel`, `sessions-action-error`.
 */
import { type JSX, type ReactNode, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { listMayScroll } from "../axis-lock.ts";
import type { DrawerRowActionsState } from "../drawer-row-actions.ts";
import {
  type SwipeAction,
  archiveConfirm,
  deleteConfirm,
  swipeActions,
} from "../drawer-row-menu.ts";
import type { ProjectNewSessionView } from "../project-new-session.ts";
import { archivedView, groupSessions, sessionLine, sessionMeta } from "../session-groups.ts";
import type { viewModel } from "../session-list-controller.ts";
import type { SessionRow } from "../session-list.ts";
import { type SwipeState, swipeReduce, swipeShowsChevron } from "../swipe-row.ts";
import { DENSE_FONT_SCALE, type Palette, radius, size, space, typography } from "../theme.ts";
import { ActionSheet } from "../ui/ActionSheet.tsx";
import { AxisLockContext, useAxisLockState } from "../ui/AxisLock.tsx";
import { BandSection } from "../ui/BandSection.tsx";
import { Banner } from "../ui/Banner.tsx";
import { CompactBar, useCompactTitle } from "../ui/CompactBar.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { HeaderIcon } from "../ui/HeaderIcon.tsx";
import { Icon } from "../ui/Icon.tsx";
import { PillButton } from "../ui/PillButton.tsx";
import { Row } from "../ui/Row.tsx";
import { ScreenHeader } from "../ui/ScreenHeader.tsx";
import { StatusDot } from "../ui/StatusDot.tsx";
import { SwipeRow } from "../ui/SwipeRow.tsx";
import { Text, TextInput } from "../ui/Text.tsx";

export interface SessionsScreenProps {
  readonly palette: Palette;
  readonly view: ReturnType<typeof viewModel>;
  /** The project (computer) name: the large title. */
  readonly title: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onOpen: (row: SessionRow) => void;
  /** Present only when the stack can go back. */
  readonly onBack?: () => void;
  /** Opened from the drawer's magnifier: the search field takes focus when it appears. */
  readonly focusSearch?: boolean;
  /** The New session bar (`projectNewSessionView`). */
  readonly newSession: ProjectNewSessionView;
  /** Every tap on the pill, dimmed or not: the caller decides what it does. */
  readonly onNewSession: () => void;
  readonly onNewSessionDismiss: () => void;
  /** The shared row-actions controller's state (busy rows, the last error). */
  readonly rowActions: DrawerRowActionsState;
  /** Archive / Stop & archive, after its confirmation when it asked one. */
  readonly onArchive: (row: SessionRow) => void;
  readonly onUnarchive: (row: SessionRow) => void;
  /** The delete confirmation's Delete. */
  readonly onDelete: (row: SessionRow) => void;
  readonly onDismissActionError: () => void;
}

/** A confirmation on screen: which row, and which sheet. */
interface Confirming {
  readonly row: SessionRow;
  readonly kind: "delete" | "archive";
}

function Section({
  title,
  rows,
  palette,
  renderRow,
  testID,
}: {
  readonly title: string;
  readonly rows: readonly SessionRow[];
  readonly palette: Palette;
  readonly renderRow: (row: SessionRow, first: boolean) => ReactNode;
  readonly testID?: string;
}): JSX.Element | null {
  if (rows.length === 0) {
    return null;
  }
  return (
    <View testID={testID} style={styles.section}>
      <BandSection palette={palette} title={title}>
        {rows.map((row, index) => renderRow(row, index === 0))}
      </BandSection>
    </View>
  );
}

export function SessionsScreen({
  palette,
  view,
  title,
  refreshing,
  onRefresh,
  onLoadMore,
  onRetry,
  onOpen,
  onBack,
  focusSearch,
  newSession,
  onNewSession,
  onNewSessionDismiss,
  rowActions,
  onArchive,
  onUnarchive,
  onDelete,
  onDismissActionError,
}: SessionsScreenProps): JSX.Element {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const groups = groupSessions(view.sections, query);
  // The person's own Archived toggle: undefined until touched (`archivedView`).
  const [archivedOpen, setArchivedOpen] = useState<boolean | undefined>(undefined);
  const archived = archivedView(groups, { open: archivedOpen, query });
  const [swipe, setSwipe] = useState<SwipeState>({ open: null, openedAt: null });
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const dismissSwipe = (): void => setSwipe((s) => swipeReduce(s, { type: "dismiss" }));
  // One axis at a time (docs/fix/swipe-axis-lock.md): the rows and the list
  // share this lock, and `listScrollable` is its only rendered bit.
  const axis = useAxisLockState();
  /** The list's last offset: where it was when a row opened (F14's threshold). */
  const scrollY = useRef(0);

  /** A TAP on a revealed action (or VoiceOver's rotor): the row closes, then the action. */
  const act = (row: SessionRow, action: SwipeAction): void => {
    setSwipe((s) => swipeReduce(s, { type: "action", id: row.sessionId }));
    if (action.kind === "delete") {
      setConfirming({ row, kind: "delete" });
    } else if (action.kind === "unarchive") {
      onUnarchive(row);
    } else if (action.confirm) {
      setConfirming({ row, kind: "archive" });
    } else {
      onArchive(row);
    }
  };

  const renderRow = (row: SessionRow, first: boolean): ReactNode => {
    const actions = swipeActions(row);
    return (
      <SwipeRow
        key={row.sessionId}
        palette={palette}
        ground={palette.band}
        first={first}
        actions={actions}
        open={swipe.open === row.sessionId}
        busy={rowActions.busy.has(row.sessionId)}
        onSettled={(open) =>
          setSwipe((s) =>
            swipeReduce(s, { type: "settled", id: row.sessionId, open, y: scrollY.current }),
          )
        }
        onAction={(action) => act(row, action)}
      >
        <Row
          testID={`session-${row.sessionId}`}
          palette={palette}
          first={first}
          minHeight={size.rowSession}
          title={row.title}
          titleLines={1}
          titleWeight="600"
          dimmed={row.archived}
          accessibilityLabel={`${row.title}, ${sessionMeta(row)}`}
          accessibilityActions={actions.map((a) => ({ name: a.kind, label: a.label }))}
          onAccessibilityAction={(name) => {
            const action = actions.find((a) => a.kind === name);
            if (action !== undefined) {
              act(row, action);
            }
          }}
          // A tap while a row is swiped open only closes it (the iOS rule).
          onPress={() => (swipe.open === null ? onOpen(row) : dismissSwipe())}
          chevron={swipeShowsChevron(swipe.open, row.sessionId)}
        >
          <View style={styles.meta} testID={`session-${row.sessionId}-line`}>
            {row.archived ? null : (
              <StatusDot palette={palette} tone={row.running ? "running" : "offline"} size={7} />
            )}
            {!row.archived && row.attached > 0 ? (
              <Icon name="terminal" color={palette.sec} size={12} />
            ) : null}
            <Text
              numberOfLines={1}
              style={[typography.footnote, styles.metaText, { color: palette.sec }]}
            >
              {sessionLine(row)}
            </Text>
          </View>
        </Row>
      </SwipeRow>
    );
  };
  const confirmSheet =
    confirming === null
      ? null
      : confirming.kind === "delete"
        ? deleteConfirm(confirming.row, { isOpen: false })
        : archiveConfirm(confirming.row);
  const nothingYet = view.status === "loading" && view.sections.active.length === 0;
  const anyRows = view.sections.active.length + view.sections.archived.length > 0;
  const compact = useCompactTitle();
  return (
    <AxisLockContext.Provider value={axis.value}>
      <View style={[styles.root, { backgroundColor: palette.bg }]}>
        <ScrollView
          testID="sessions-list"
          style={{ backgroundColor: palette.bg }}
          contentContainerStyle={styles.content}
          scrollEnabled={listMayScroll(axis.lock)}
          onScroll={(event) => {
            compact.onScroll(event);
            // An open row closes only on a REAL scroll since it opened (F14).
            const y = event.nativeEvent.contentOffset.y;
            scrollY.current = y;
            setSwipe((s) => swipeReduce(s, { type: "scrolled", y }));
          }}
          // The axis lock: a finger-driven scroll owns the touch until it ends.
          onScrollBeginDrag={() => axis.value.dispatch({ type: "listDrag" })}
          onScrollEndDrag={() => axis.value.dispatch({ type: "fingerUp" })}
          onTouchStart={(event) => {
            // A new FIRST finger: clears any lock a lost release left behind.
            if (event.nativeEvent.touches.length <= 1) {
              axis.value.dispatch({ type: "touchStart" });
            }
          }}
          scrollEventThrottle={compact.scrollEventThrottle}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={palette.accent}
            />
          }
        >
          <ScreenHeader
            palette={palette}
            title={title}
            left={
              onBack === undefined ? undefined : (
                <HeaderIcon
                  palette={palette}
                  testID="sessions-back"
                  icon="chevron.left"
                  accessibilityLabel="Back"
                  onPress={onBack}
                />
              )
            }
          />
          <View style={styles.body}>
            {anyRows ? (
              <View style={[styles.search, { backgroundColor: palette.fill }]}>
                <Icon name="magnifyingglass" color={palette.sec} size={15} />
                <TextInput
                  testID="sessions-search"
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search sessions"
                  placeholderTextColor={palette.sec}
                  style={[typography.body, styles.searchInput, { color: palette.label }]}
                  autoCorrect={false}
                  autoCapitalize="none"
                  clearButtonMode="while-editing"
                  returnKeyType="search"
                  autoFocus={focusSearch === true}
                  accessibilityLabel="Search sessions"
                />
              </View>
            ) : null}
            {view.stale ? (
              <Banner
                palette={palette}
                testID="sessions-stale"
                tone="warn"
                icon="wifi.slash"
                title="Reconnecting…"
                body={view.error ?? "Showing the last list this phone saw."}
              />
            ) : null}
            {rowActions.error === null ? null : (
              <Banner
                palette={palette}
                tone="error"
                icon="exclamationmark.triangle"
                body={rowActions.error}
                bodyTestID="sessions-action-error"
                action={{
                  label: "Dismiss",
                  onPress: onDismissActionError,
                  testID: "sessions-action-dismiss",
                }}
              />
            )}
            {nothingYet ? (
              <EmptyState
                palette={palette}
                loading
                testID="sessions-loading"
                title="Loading sessions…"
              />
            ) : null}
            {view.status === "failed" ? (
              <Banner
                palette={palette}
                tone="error"
                icon="exclamationmark.triangle"
                title="Couldn't load the sessions"
                body={view.error ?? "Something went wrong"}
                bodyTestID="sessions-error"
                action={{ label: "Retry", onPress: onRetry, testID: "sessions-retry" }}
              />
            ) : null}
            {view.empty ? (
              <EmptyState
                palette={palette}
                testID="sessions-empty"
                icon="terminal"
                title="No sessions yet"
                body="Start one with New session."
              />
            ) : null}
            {groups.noMatch ? (
              <EmptyState
                palette={palette}
                testID="sessions-no-match"
                icon="magnifyingglass"
                title="No matches"
                body={`Nothing called “${query.trim()}”.`}
              />
            ) : null}
            {groups.running.length + groups.idle.length > 0 || groups.pinned.length > 0 ? (
              <View testID="section-active" style={styles.sections}>
                <Section
                  testID="section-pinned"
                  title="Pinned"
                  rows={groups.pinned}
                  palette={palette}
                  renderRow={renderRow}
                />
                <Section
                  title="Running"
                  rows={groups.running}
                  palette={palette}
                  renderRow={renderRow}
                />
                <Section title="Idle" rows={groups.idle} palette={palette} renderRow={renderRow} />
              </View>
            ) : null}
            {archived.count === 0 ? null : (
              // «Archived · n», collapsed until tapped (Design 6): the drawer's rule.
              <View testID="section-archived" style={styles.section}>
                <BandSection palette={palette}>
                  <Row
                    testID="section-archived-toggle"
                    palette={palette}
                    first
                    minHeight={size.rowAction}
                    icon="archivebox"
                    title={`Archived · ${archived.count}`}
                    accessibilityLabel={`Archived, ${archived.count}, ${archived.rows === null ? "collapsed" : "expanded"}`}
                    onPress={() => {
                      dismissSwipe();
                      setArchivedOpen(archived.rows === null);
                    }}
                    trailing={
                      <Icon
                        name={archived.rows === null ? "chevron.right" : "chevron.down"}
                        color={palette.sec}
                        size={14}
                      />
                    }
                  />
                  {archived.rows?.map((row) => renderRow(row, false))}
                </BandSection>
              </View>
            )}
            {view.canLoadMore ? (
              <BandSection palette={palette}>
                <Row
                  testID="sessions-more"
                  palette={palette}
                  first
                  minHeight={size.rowAction}
                  tone="accent"
                  title="Load more"
                  onPress={onLoadMore}
                />
              </BandSection>
            ) : null}
          </View>
        </ScrollView>
        {newSession.error === null ? null : (
          <Pressable
            testID="sessions-new-error"
            accessibilityRole="button"
            accessibilityHint="Dismisses this message"
            onPress={onNewSessionDismiss}
            style={styles.newError}
          >
            <Text style={[typography.footnote, { color: palette.red }]}>{newSession.error}</Text>
          </Pressable>
        )}
        {/* The drawer's footer, same metrics (D1). */}
        <View
          testID="sessions-new-bar"
          style={[
            styles.newBar,
            { borderTopColor: palette.sepChat, paddingBottom: Math.max(insets.bottom, 10) },
          ]}
        >
          {newSession.reason === null ? null : (
            <Text
              testID="sessions-new-reason"
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.footnote, styles.newReason, { color: palette.sec }]}
            >
              {newSession.reason}
            </Text>
          )}
          <View style={styles.newGap} />
          <PillButton
            palette={palette}
            testID="sessions-new"
            label="New session"
            icon="plus"
            height={40}
            disabled={!newSession.enabled}
            busy={newSession.busy}
            accessibilityLabel={newSession.accessibilityLabel}
            onPress={onNewSession}
          />
        </View>
        <ActionSheet
          palette={palette}
          visible={confirming !== null && confirmSheet !== null}
          testID="sessions-confirm-sheet"
          {...(confirmSheet === null
            ? {}
            : { title: confirmSheet.title, message: confirmSheet.message })}
          actions={
            confirming === null || confirmSheet === null
              ? []
              : [
                  {
                    label: confirmSheet.confirmLabel,
                    testID:
                      confirming.kind === "delete"
                        ? "sessions-delete-confirm"
                        : "sessions-archive-confirm",
                    destructive: true,
                    onPress: () => {
                      const { row, kind } = confirming;
                      setConfirming(null);
                      if (kind === "delete") {
                        onDelete(row);
                      } else {
                        onArchive(row);
                      }
                    },
                  },
                ]
          }
          cancelTestID="sessions-confirm-cancel"
          onCancel={() => setConfirming(null)}
        />
        <CompactBar palette={palette} title={title} shown={compact.shown} />
      </View>
    </AxisLockContext.Provider>
  );
}

// ONE left edge (visual review V3): each band is full-width with its own 20 pt
// gutter, so the body adds none; the distance between two sections is the band's
// own `space.sectionTop` (Design 4), not a wrapper gap on top of it.
const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingBottom: 40 },
  body: { paddingTop: 8 },
  sections: { gap: 0 },
  // BandSection owns the section rhythm; the only thing this wrapper adds is the
  // id a flow asserts.
  section: { gap: 0 },
  meta: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaText: { flexShrink: 1 },
  // The 44 pt pill (mockup `Sessions`: radius 22), on the page margin.
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: size.touch,
    borderRadius: size.touch / 2,
    marginHorizontal: space.inset,
    paddingHorizontal: 14,
  },
  searchInput: { flex: 1, paddingVertical: 8 },
  newError: { paddingHorizontal: space.rowX, paddingVertical: 8 },
  newBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 6,
    paddingHorizontal: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  // The reason starts on the page margin and wraps rather than push the pill out.
  newReason: { flexShrink: 1, paddingHorizontal: 10 },
  newGap: { flex: 1 },
});

/**
 * «Before you pair» and, after «Not now», «Pairing is off»
 * (docs/feat/app-privacy-consent.md, mockup variant C). A DUMB renderer: the
 * words and the step come from `pair-consent.ts`.
 */
import type { JSX } from "react";
import { AccessibilityInfo, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CONSENT_COPY } from "../pair-consent.ts";
import { type Palette, space, typography } from "../theme.ts";
import { Banner } from "../ui/Banner.tsx";
import { HeaderIcon } from "../ui/HeaderIcon.tsx";
import { PillButton } from "../ui/PillButton.tsx";
import { PrivacyLink } from "../ui/PrivacyLink.tsx";
import { ScreenHeader } from "../ui/ScreenHeader.tsx";
import { Text } from "../ui/Text.tsx";

/** Queued, so the focus change of the same tap does not cut it off. */
function announce(title: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(title, { queue: true });
}

export interface PairConsentScreenProps {
  readonly palette: Palette;
  readonly step: "ask" | "refused";
  /** The pairing screen's own title, kept while pairing is off. */
  readonly pairTitle: string;
  readonly onAllow: () => void;
  readonly onRefuse: () => void;
  readonly onReadAgain: () => void;
  /** Leave the screen (the header's Cancel): absent when Pair is the root. */
  readonly onBack?: () => void;
}

export function PairConsentScreen({
  palette,
  step,
  pairTitle,
  onAllow,
  onRefuse,
  onReadAgain,
  onBack,
}: PairConsentScreenProps): JSX.Element {
  const insets = useSafeAreaInsets();
  const ask = step === "ask";
  return (
    // It scrolls at the largest text sizes; at the others the buttons sit at the bottom.
    // One per step, so each starts at its top.
    <ScrollView
      key={step}
      testID={ask ? "pair-consent" : "pair-consent-off"}
      style={[styles.root, { backgroundColor: palette.bg }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 8 }]}
    >
      <ScreenHeader
        palette={palette}
        title={ask ? CONSENT_COPY.title : pairTitle}
        left={
          onBack === undefined ? undefined : (
            <HeaderIcon
              testID="pair-back"
              palette={palette}
              label="Cancel"
              accessibilityLabel="Cancel"
              onPress={onBack}
            />
          )
        }
      />
      {ask ? (
        <>
          <View style={styles.words}>
            {CONSENT_COPY.body.map((paragraph) => (
              <Text
                key={paragraph}
                style={[typography.body, styles.paragraph, { color: palette.label }]}
              >
                {paragraph}
              </Text>
            ))}
            <PrivacyLink palette={palette} />
          </View>
          <View style={styles.buttons}>
            <PillButton
              testID="pair-consent-continue"
              palette={palette}
              label={CONSENT_COPY.allow}
              onPress={onAllow}
            />
            <PillButton
              testID="pair-consent-not-now"
              palette={palette}
              kind="neutral"
              label={CONSENT_COPY.refuse}
              onPress={() => {
                onRefuse();
                announce(CONSENT_COPY.refusedTitle);
              }}
            />
          </View>
        </>
      ) : (
        <View style={styles.off}>
          <Banner
            palette={palette}
            title={CONSENT_COPY.refusedTitle}
            body={CONSENT_COPY.refusedBody}
            action={{
              label: CONSENT_COPY.readAgain,
              onPress: () => {
                onReadAgain();
                announce(CONSENT_COPY.title);
              },
              testID: "pair-consent-read-again",
            }}
          />
          <PrivacyLink palette={palette} centred />
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flexGrow: 1 },
  words: { gap: 16, paddingTop: 20, paddingHorizontal: space.inset },
  // Yoga can round a tall text one pixel short at 3x, and iOS then drops its last
  // line; a fraction of a point makes it round up (docs/feat/app-privacy-consent.md).
  paragraph: { paddingBottom: 0.1 },
  buttons: { marginTop: "auto", gap: 12, paddingTop: 24, paddingHorizontal: space.inset },
  off: { gap: 8, paddingTop: 20 },
});

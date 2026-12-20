/**
 * The privacy policy's link (docs/feat/app-privacy-consent.md): the underlined
 * words and the ↗ that says the browser opens. Render only.
 */
import type { JSX } from "react";
import { Linking, Pressable } from "react-native";
import { PRIVACY_POLICY_LABEL, PRIVACY_POLICY_URL } from "../pair-consent.ts";
import { type Palette, size as SIZE, typography } from "../theme.ts";
import { Icon } from "./Icon.tsx";
import { Text } from "./Text.tsx";

export function openPrivacyPolicy(): void {
  void Linking.openURL(PRIVACY_POLICY_URL);
}

export function PrivacyLink({
  palette,
  centred = false,
}: {
  readonly palette: Palette;
  readonly centred?: boolean;
}): JSX.Element {
  return (
    <Pressable
      testID="privacy-link"
      accessibilityRole="link"
      accessibilityLabel={PRIVACY_POLICY_LABEL}
      accessibilityHint="Opens in your browser"
      onPress={openPrivacyPolicy}
      style={({ pressed }) => ({
        alignSelf: centred ? "center" : "flex-start",
        minHeight: SIZE.touch,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        opacity: pressed ? 0.5 : 1,
      })}
    >
      <Text
        style={[typography.subhead, { color: palette.accent, textDecorationLine: "underline" }]}
      >
        {PRIVACY_POLICY_LABEL}
      </Text>
      <Icon name="arrow.up.right" color={palette.accent} size={13} weight="regular" />
    </Pressable>
  );
}

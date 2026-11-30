/**
 * THE switch (docs/feat/mobile-tool-toggles.md OD7): the native one, its on
 * track tinted with the app accent. The off track and the thumb are UIKit's, and
 * so are iOS's own On/Off Labels (a system accessibility setting a `UISwitch`
 * honours by itself). Every switch of the app is this one. Render only.
 */
import type { JSX } from "react";
import { Switch, type SwitchProps } from "react-native";
import type { Palette } from "../theme.ts";

export interface ToggleProps
  extends Pick<
    SwitchProps,
    "value" | "onValueChange" | "disabled" | "testID" | "accessibilityLabel"
  > {
  readonly palette: Palette;
}

export function Toggle({ palette, ...props }: ToggleProps): JSX.Element {
  return <Switch trackColor={{ true: palette.accentFill }} {...props} />;
}

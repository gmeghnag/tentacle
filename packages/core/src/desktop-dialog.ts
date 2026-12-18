/**
 * Is a dialog button asked about before it is pressed?
 * (docs/fix/desktop-sheet-dialog.md D4; the owner's rule of 2026-12-18, provisional)
 *
 * The OS helper reports FACTS: the dialog's identifier, how many buttons it has,
 * and each button's identifier and role. The rule reads those and NEVER a title or
 * the dialog's text, so it is the same in every language. PURE.
 */

/** One button of a dialog, as the helper read it. An unknown fact is "" or false. */
export interface DesktopDialogButton {
  /** Its title, for the person only: no rule reads it. */
  readonly label: string;
  /** The toolkit's identifier (macOS `AXIdentifier`, Windows `AutomationId`). */
  readonly id: string;
  /** It is the dialog's default button. */
  readonly default: boolean;
  /** It is the dialog's Cancel button. */
  readonly cancel: boolean;
}

/** What one input would press inside a dialog, as the helper read it. */
export interface DesktopDialogChoice {
  /** The dialog's own identifier (macOS: `save-panel`, `open-panel`), else "". */
  readonly dialog: string;
  /** How many buttons the dialog has; 0 when they cannot be read. */
  readonly buttons: number;
  /** The buttons the input may press. Empty: there is a dialog, but none is readable. */
  readonly presses: readonly DesktopDialogButton[];
  /** The dialog's static text, for the person only: no rule reads it. */
  readonly text: string;
}

/** macOS's own file panels, where only «don't save» throws anything away. */
const FILE_PANELS: ReadonlySet<string> = new Set(["save-panel", "open-panel"]);
const DONT_SAVE = "DontSaveButton";

/** May this one button be pressed only after an ask? */
export function buttonAsks(
  button: DesktopDialogButton,
  choice: Pick<DesktopDialogChoice, "dialog" | "buttons">,
): boolean {
  if (FILE_PANELS.has(choice.dialog)) {
    return button.id === DONT_SAVE;
  }
  // One button is no choice. Otherwise a confirmation: all of them but Cancel.
  return choice.buttons !== 1 && !button.cancel;
}

/** Does this press need the person's OK? What cannot be read does. */
export function asksBeforePressing(choice: DesktopDialogChoice): boolean {
  return choice.presses.length === 0 || choice.presses.some((b) => buttonAsks(b, choice));
}

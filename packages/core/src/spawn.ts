/**
 * Spawn options for a child that must not open a console window.
 *
 * A daemon started without a console (Windows `detached`) leaves every console
 * child to allocate a NEW VISIBLE console unless `windowsHide` is set; the
 * child then runs with its stdio pipes as usual. The flag is ignored on
 * macOS/Linux, so it is always safe to add. Pure: a new object, input untouched.
 */
export function withHiddenWindow<const T extends object>(options: T): T & { windowsHide: true } {
  return { ...options, windowsHide: true };
}

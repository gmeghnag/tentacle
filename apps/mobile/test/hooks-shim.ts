/**
 * The render walkers call function components OUTSIDE React, so a component that
 * reads a context (`PressArea`) would throw. Importing this installs a minimal
 * dispatcher: a context reads its default, state and refs are inert.
 */
import * as React from "react";

const internals = (
  React as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

internals.H = {
  useContext: (context: { _currentValue: unknown }) => context._currentValue,
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}],
  useMemo: (make: () => unknown) => make(),
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
};

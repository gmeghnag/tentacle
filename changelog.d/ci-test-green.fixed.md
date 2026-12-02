- **CI: the `test` workflow's own failures fixed.** The Windows probe builds its
  temp fixture under a canonical (`realpathSync.native`) base, so a runner's
  short-name 8.3 `TEMP` is no longer compared against another spelling of
  itself; the TUI tests that read a frame after a fixed sleep now wait on the
  condition instead — Ink's stdin subscription, the mount frame read before
  `unmount()`, and the run's frames where `CI`'s own `unmount` blanks the last
  one; and the sub-agent worktree test keeps its fixtures under the OS temp dir
  instead of a machine-specific `/Users/...` path.

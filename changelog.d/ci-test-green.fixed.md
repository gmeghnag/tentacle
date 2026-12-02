- **CI: the `test` workflow's own failures fixed.** The Windows probe builds its
  temp fixture under a canonical (`realpathSync.native`) base, so a runner's
  short-name 8.3 `TEMP` is no longer compared against another spelling of
  itself; two TUI tests poll the frame they assert instead of sleeping before
  it; and the sub-agent worktree test keeps its fixtures under the OS temp dir
  instead of a machine-specific `/Users/...` path.

// Child of confinement-errno.test.ts (docs/fix/confinement-emfile.md): run
// under `ulimit -n 128`, it fills the fd table, then does ONE confined op and
// prints one JSON line. `read` frees ONE fd in `beforeOpen` (the open takes it,
// the table is full again for the re-confinement): the fail-open shape.
import { closeSync, openSync, realpathSync } from "node:fs";
import { HostExecution } from "../../src/index.ts";

const [mode, root, target] = process.argv.slice(2) as [string, string, string];
const fds: number[] = [];
const env = new HostExecution({
  root,
  cwd: root,
  beforeOpen: () => {
    const fd = fds.pop();
    if (fd !== undefined) {
      closeSync(fd);
    }
  },
});
try {
  for (;;) {
    fds.push(openSync("/dev/null", "r"));
  }
} catch {
  // The table is full.
}
let probe = "";
try {
  realpathSync(root);
  probe = "realpath ok";
} catch (error) {
  probe = `realpath ${(error as NodeJS.ErrnoException).code}`;
}
try {
  if (mode === "write") {
    await env.writeFile(target, "x");
    console.log(JSON.stringify({ probe, ok: true }));
  } else {
    const r = await env.readConfinedBytes(target, { maxBytes: 100 });
    console.log(JSON.stringify({ probe, ok: true, read: new TextDecoder().decode(r.bytes) }));
  }
} catch (error) {
  const x = error as NodeJS.ErrnoException & { reason?: string };
  console.log(
    JSON.stringify({
      probe,
      ok: false,
      name: x.name,
      code: x.code,
      reason: x.reason,
      message: x.message,
    }),
  );
}

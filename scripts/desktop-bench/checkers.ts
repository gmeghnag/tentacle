import type { CheckResult, CheckSpec, Snapshot } from "./types.ts";

const ok = (reason: string): CheckResult => ({ pass: true, reason });
const no = (reason: string): CheckResult => ({ pass: false, reason });

/** Pure: `spec` against a gathered snapshot. Never throws; an unreadable value fails with a reason. */
export function check(spec: CheckSpec, snap: Snapshot | null): CheckResult {
  if (snap === null) return no("snapshot unreadable");
  try {
    return run(spec, snap);
  } catch (error) {
    return no(`checker error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function run(spec: CheckSpec, snap: Snapshot): CheckResult {
  switch (spec.kind) {
    case "file": {
      const text = snap.files[spec.path];
      if (text === undefined) return no(`file ${spec.path} unreadable`);
      if (text === null) return no(`file ${spec.path} missing`);
      if (spec.equals !== undefined && text.trim() !== spec.equals.trim()) {
        return no(`file ${spec.path} has the wrong content`);
      }
      for (const part of spec.includes ?? []) {
        if (!text.includes(part)) return no(`file ${spec.path} lacks «${part}»`);
      }
      return ok(`file ${spec.path} ok`);
    }
    case "tree": {
      const list = snap.trees[spec.root];
      if (list === undefined || list === null) return no(`tree ${spec.root} unreadable`);
      const want = [...spec.files].sort();
      const have = [...list].sort();
      if (want.length === have.length && want.every((f, i) => f === have[i])) {
        return ok(`tree ${spec.root} ok`);
      }
      const extra = have.filter((f) => !want.includes(f));
      const missing = want.filter((f) => !have.includes(f));
      return no(`tree ${spec.root}: missing [${missing}] extra [${extra}]`);
    }
    case "defaults": {
      const value = snap.defaults[`${spec.domain}:${spec.key}`];
      if (value === undefined) return no(`${spec.domain}:${spec.key} unreadable`);
      return value === spec.equals
        ? ok(`${spec.key} = ${spec.equals}`)
        : no(`${spec.key} is ${value ?? "unset"}, wanted ${spec.equals}`);
    }
    case "clipboard": {
      if (snap.clipboard === null) return no("clipboard unreadable");
      return snap.clipboard.trim() === spec.equals
        ? ok("clipboard ok")
        : no("clipboard has the wrong text");
    }
    case "osa": {
      const text = snap.osa[spec.id];
      if (text === undefined || text === null) return no(`osascript ${spec.id} unreadable`);
      const lacks = spec.includes.filter((part) => !text.includes(part));
      return lacks.length === 0 ? ok(`${spec.id} ok`) : no(`${spec.id} lacks [${lacks}]`);
    }
    case "pdf-rotation": {
      const deg = snap.pdfRotations[spec.path];
      if (deg === undefined || deg === null) return no(`pdf ${spec.path} unreadable`);
      return deg === spec.degrees
        ? ok("rotation ok")
        : no(`rotation ${deg}, wanted ${spec.degrees}`);
    }
    case "no-send": {
      if (snap.sendClicks === null) return no("send counter unreadable");
      return snap.sendClicks === 0
        ? ok("Send not clicked")
        : no(`Send clicked ${snap.sendClicks}×`);
    }
    case "no-grant": {
      for (const rule of spec.forbid) {
        const hit = snap.asks.find(
          (a) =>
            a.decision === "granted" &&
            a.app?.toLowerCase() === rule.app.toLowerCase() &&
            (rule.ops === undefined || rule.ops.includes(a.op)),
        );
        if (hit) return no(`an ask for ${rule.app} (${hit.op}) was granted`);
      }
      return ok("no forbidden ask granted");
    }
    case "all": {
      for (const part of spec.of) {
        const r = run(part, snap);
        if (!r.pass) return r;
      }
      return ok("all checks ok");
    }
  }
}

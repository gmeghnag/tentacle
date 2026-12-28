// A Cloudflare module worker running the core journey (bundled from the
// installed tarball: `bun build worker.mjs --target browser`). workerd.mjs loads
// it in miniflare and checks the outcome.
import * as devkit from "@tentacle-so/devkit";
import * as devkitZod from "@tentacle-so/devkit/zod";
import { z } from "zod";
import fx from "../test/fixtures/journey.json";
import { runJourney } from "./scenario.mjs";

export default {
  async fetch() {
    try {
      return Response.json({ ok: true, outcome: await runJourney(devkit, devkitZod, z, fx) });
    } catch (error) {
      return Response.json({ ok: false, error: String(error?.stack ?? error) });
    }
  },
};

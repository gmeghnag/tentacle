/**
 * docs/feat/job-rows-s1.md — a background job's launch metadata on the wire.
 *
 * Both carriers (the `jobs` row, also the snapshot's, and `background_exit`)
 * gain an optional `description` (the job's intent) and `callId` (the launching
 * call). Additive display fields: kept when sent, a frame without them still
 * parses (an older daemon), nothing is `.strict()`.
 */
import { describe, expect, test } from "bun:test";
import { BackgroundExitSchema, JobRowSchema, SessionUpdateSchema } from "../src/index.ts";

const row = { id: "bg-1", command: "sleep 100", startedAt: 1, status: "running" };
const exit = {
  type: "background_exit",
  jobId: "bg-1",
  command: "sleep 100",
  status: "exited",
  exitCode: 0,
};

describe("job-rows-s1: launch metadata on the wire", () => {
  test("JobRowSchema keeps description and callId", () => {
    const parsed = JobRowSchema.parse({
      ...row,
      description: "Wait for the build",
      callId: "call_7",
    });
    expect(parsed.description).toBe("Wait for the build");
    expect(parsed.callId).toBe("call_7");
  });

  test("JobRowSchema accepts a row without them (an older daemon)", () => {
    const parsed = JobRowSchema.parse(row);
    expect("description" in parsed).toBe(false);
    expect("callId" in parsed).toBe(false);
  });

  test("BackgroundExitSchema keeps description and callId", () => {
    const parsed = BackgroundExitSchema.parse({
      ...exit,
      description: "Wait for the build",
      callId: "call_7",
    });
    expect(parsed.description).toBe("Wait for the build");
    expect(parsed.callId).toBe("call_7");
  });

  test("JobRowSchema keeps a job's name, and rows without one still parse (D4)", () => {
    expect(JobRowSchema.parse({ ...row, name: "nap" }).name).toBe("nap");
    expect("name" in JobRowSchema.parse(row)).toBe(false);
    // Lenient on the wire: every reader validates it (`isSubagentName`).
    expect(JobRowSchema.parse({ ...row, name: "Evil\u001b[31m" }).name).toBe("Evil\u001b[31m");
  });

  test("BackgroundExitSchema carries the same name, and stays optional", () => {
    expect(BackgroundExitSchema.parse({ ...exit, name: "nap" }).name).toBe("nap");
    expect("name" in BackgroundExitSchema.parse(exit)).toBe(false);
  });

  test("BackgroundExitSchema accepts an exit without them", () => {
    const parsed = BackgroundExitSchema.parse(exit);
    expect("description" in parsed).toBe(false);
    expect("callId" in parsed).toBe(false);
  });

  test("the session/update union carries both on a jobs frame and an exit frame", () => {
    const jobs = SessionUpdateSchema.parse({
      type: "jobs",
      jobs: [{ ...row, description: "d", callId: "c" }],
    });
    expect(jobs).toMatchObject({ jobs: [{ description: "d", callId: "c" }] });
    const ex = SessionUpdateSchema.parse({ ...exit, description: "d", callId: "c" });
    expect(ex).toMatchObject({ description: "d", callId: "c" });
  });
});

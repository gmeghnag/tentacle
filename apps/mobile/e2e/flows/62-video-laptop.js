/**
 * Flow 62's world (docs/feat/session-video.md SV2): the LAPTOP runs one turn on
 * this flow's session that presents the blender render (`project/v8.mp4`, a
 * workspace file `run.ts` writes), so the phone draws one video card.
 */
const prompt = `CALL present ${JSON.stringify({ title: "V8 animation", id: "v8", path: "project/v8.mp4" })}`;
const response = http.get(
  `http://${MAESTRO_HOOKS}/laptop-prompt?session=${VIDEO_ID}&answer=allow&prompt=${encodeURIComponent(prompt)}`,
);
if (!response.ok) {
  throw new Error(`laptop-prompt failed: ${response.status} ${response.body}`);
}

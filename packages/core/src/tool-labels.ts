/**
 * Display labels for built-in tools (TUI, permission prompts, sub-agent
 * progress). DISPLAY ONLY: the tool's name — what the model calls, what hook
 * matchers and agent-def `tools:` lists use — is unchanged. Unknown names
 * (MCP tools, future tools) display as their name.
 */
const TOOL_LABELS: Readonly<Record<string, string>> = {
  shell: "Bash",
  // A job's read is a READ of what the job printed (docs/feat/job-rows-s3.md
  // D11): one verb for the TUI row, the phone's step name, the Activity sheet
  // and the permission prompt, so nothing says `BashOutput` again.
  shell_output: "Read output",
  shell_kill: "BashKill",
  fs_read: "Read",
  fs_write: "Write",
  fs_edit: "Edit",
  fs_multi_edit: "MultiEdit",
  search: "Search",
  agent_task: "Agent",
  skill: "Skill",
  present: "Present",
  schedule_create: "Schedule",
  schedule_control: "Schedules",
  // A chart is shown, never acted on: the row reads `Chart`, the way `Read`/
  // `Edit` are the display names of the fs tools (docs/feat/model-charts.md D3).
  chart: "Chart",
  // A 3D scene is shown, never acted on: the row reads `Scene`
  // (docs/feat/scene3d-core.md).
  scene3d: "Scene",
  // A diagram is shown, never acted on either: the row reads `Diagram`
  // (docs/feat/model-diagrams.md D2).
  diagram: "Diagram",
  // The model looks at an extracted picture (docs/feat/image-view.md D10).
  image_view: "Image",
};

/** The display label for a tool name; the name itself when it has none. */
export function toolLabel(name: string): string {
  return Object.hasOwn(TOOL_LABELS, name) ? (TOOL_LABELS[name] as string) : name;
}

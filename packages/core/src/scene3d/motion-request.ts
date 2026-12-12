/**
 * Does the user ask for MOTION? (docs/feat/scene3d-physics.md, owner decision
 * 10/12: the physics format is offered on request only.) Pure: the
 * `scene3d_physics` tool's `offered` reads it, so an ordinary scene request
 * carries zero extra prompt tokens, and the first user message that asks for
 * something to fall, bounce, roll, swing or be pushed brings the tool in.
 *
 * Italian and English. A stem matches only as a whole word (no letter, digit
 * or hyphen on either side): "cadere" counts, "cadenzato" and "rollout" do not.
 * A miss costs a static scene (the model never sees the format); a false hit
 * costs ~100 prompt tokens. So the words are the physics ones, and they count
 * only in a 3D conversation, never in a coding session's "git push".
 */
import type { ChatMessage } from "../model.ts";
import { MOTION_POINTER } from "./motion.ts";
import { PHYSICS_POINTER } from "./physics.ts";

const MOTION_WORDS = [
  // Italian
  "fisic(?:a|he|o|i)",
  "gravit[àa]",
  "simul\\p{L}*",
  "cad(?:e|ere|ono|uta|ute|uto|uti|endo|rà|ranno|esse|a|i)",
  "rimbalz\\p{L}*",
  "rotol\\p{L}*",
  "dondol\\p{L}*",
  "oscill\\p{L}*",
  "pendol\\p{L}*",
  "cardin[ei]",
  "spin(?:go|gi|ge|giamo|gono|gere|gendo|ta|te|to|ti|gila|gilo|gile|gili)",
  "urt(?:a|o|i|are|ano|ata|ato|ando)",
  "scontr(?:o|i|a|ano|are|ata|ato|ando)",
  "lanci(?:a|o|ata|ato|ate|ati|are|ano|ando)",
  "colpi(?:sce|scono|ta|to|te|ti|re|sci)",
  "croll\\p{L}*",
  "ribalt(?:a|ano|are|ata|ato|ando|i)",
  "scivol(?:a|ano|are|ando|ata|ato)",
  "precipit\\p{L}*",
  "in movimento",
  "moviment[oi]",
  "muov\\p{L}*",
  // not "animale" (an animal): only the verb and "animazione"
  "anim(?:a|ala|alo|ali|are|arla|arlo|arle|arli|ata|ato|ate|ati|ando|azione|azioni)",
  "lasci(?:a|o|ata|ato|are)?\\s+(?:cadere|andare)",
  // mechanisms (docs/eval/scene3d-motion.md): not "ruota/ruotano", which a
  // static spiral staircase uses («ruotano di 27°»)
  "gir(?:a|ano|are|ando|ino)",
  "giri al minuto",
  "giri/min",
  "rpm",
  // English and both
  "physics",
  "gravity",
  "simulat\\p{L}*",
  "fall(?:s|ing|en)?",
  "fell",
  "drop(?:s|ped|ping)?",
  "bounc\\p{L}*",
  "roll(?:s|ing|ed)?",
  "swing(?:s|ing)?",
  "swung",
  "pendul\\p{L}*",
  "domin(?:o|ò|oes|os)",
  "hinge[ds]?",
  "collid\\p{L}*",
  "collision\\p{L}*",
  "toppl\\p{L}*",
  "tumbl\\p{L}*",
  "push(?:es|ed|ing)?",
  "knock(?:s|ed|ing)?",
  "thrown?",
  "in motion",
  "mov(?:e|es|ing)",
  "animat\\p{L}*",
  "spinning",
  "rotating",
];

const WORD = (alternatives: readonly string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}-])(?:${alternatives.join("|")})(?![\\p{L}-])`, "iu");

const MOTION = WORD(MOTION_WORDS);
/** "3D", "3-D", "3 d", "tridimensionale", "three-dimensional". */
const THREE_D = /(?<![\p{L}\p{N}])(?:3\s?-?d|tridimensional\p{L}*|three-dimensional)(?![\p{L}])/iu;
const SCENE3D_TOOL = "scene3d";

export function asksForMotion(text: string): boolean {
  return MOTION.test(text);
}

/**
 * True when some USER message asks for motion and the conversation is about a
 * 3D scene (a user message says 3D, or a `scene3d` call is in the history).
 * Order-free and derived from the history alone, so the tool stays offered
 * once asked (one change of the tool list, not one per turn) and a reload
 * gives the same answer. Assistant text, tool results and the system prompt
 * never count for motion words: the physics guide itself is full of them.
 * One exception, so the validator's pointer is never a dead end: a `scene3d`
 * result that carries `PHYSICS_POINTER` (the model wrote a physics block the
 * word list missed) brings the tool in.
 */
export function conversationAsksForMotion(messages: readonly ChatMessage[]): boolean {
  let motion = false;
  let threeD = false;
  const sceneCalls = new Set<string>();
  for (const m of messages) {
    if (m.role === "user") {
      motion ||= asksForMotion(m.content);
      threeD ||= THREE_D.test(m.content);
    } else if (m.role === "assistant") {
      for (const c of m.toolCalls ?? []) {
        if (c.name !== SCENE3D_TOOL) continue;
        threeD = true;
        sceneCalls.add(c.id);
      }
    } else if (m.role === "tool" && m.toolCallId !== undefined && sceneCalls.has(m.toolCallId)) {
      if (m.content.includes(PHYSICS_POINTER) || m.content.includes(MOTION_POINTER)) return true;
    }
    if (motion && threeD) return true;
  }
  return false;
}

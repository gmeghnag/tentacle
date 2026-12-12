/**
 * `asksForMotion` (docs/feat/scene3d-physics.md, owner decision 10/12): the
 * physics format is offered only when the user asks for motion, so an ordinary
 * scene request costs zero extra prompt tokens.
 */
import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../src/model.ts";
import { asksForMotion, conversationAsksForMotion } from "../src/scene3d/motion-request.ts";
import { MOTION_POINTER } from "../src/scene3d/motion.ts";
import { PHYSICS_POINTER } from "../src/scene3d/physics.ts";

// The S0 bench prompts (static scenes): none may bring the physics tool in.
const STATIC = [
  "Fammi un modello 3D del mio balcone: soletta 4,20 × 1,30 m, ringhiera in vetro alta 1 m, un tavolino rotondo con due sedie, due vasi grandi agli angoli e una tenda da sole a 2,60 m. Voglio poter vedere: la sera, con la tenda aperta, dall'alto, e tutto insieme (sera + tenda).",
  "Disegna in 3D la mia camera da letto: 3,5 × 4 m, altezza 2,7 m, una finestra di 1,2 × 1,4 m sulla parete lunga, letto matrimoniale 160 × 200, armadio 2 m di larghezza e 60 cm di profondità, scrivania sotto la finestra. Varianti: giorno, notte, vista dall'alto.",
  "Mostrami in 3D una libreria a giorno larga 80 cm, alta 180 cm, profonda 30 cm, con 5 ripiani, qualche libro su tre ripiani. Varianti: vuota, piena, vista frontale.",
  "Modello 3D di una scala dritta: 14 gradini, alzata 17,5 cm, pedata 28 cm, larghezza 90 cm, con corrimano a 90 cm d'altezza su un lato. Mostra le misure principali. Varianti: di lato, dall'alto.",
  "Fammi la cucina a L in 3D: un lato 2,40 m e l'altro 1,80 m, piano di lavoro a 90 cm, profondità 60 cm, pensili sopra il lato lungo, un'isola 120 × 80 al centro. Varianti: senza pensili, sera, dall'alto.",
  "Disegna in 3D una casetta da giardino 2 × 2,5 m, pareti alte 2 m, tetto a due falde con colmo a 2,6 m, una porta da 80 cm sul lato corto e una finestrella. Varianti: porta aperta, sera, vista laterale.",
  "Ricostruisci in 3D la mia postazione: scrivania 140 × 70 alta 74 cm, monitor 27 pollici su braccio, lampada da tavolo, sedia da ufficio, un portatile chiuso. Varianti: notte con lampada accesa, vista dall'alto.",
  "Fammi una scala a chiocciola in 3D: diametro 1,60 m, palo centrale, 13 gradini a ventaglio che salgono di 20 cm ciascuno e ruotano di 27° l'uno, ringhiera esterna. Varianti: dall'alto, di lato.",
  "Mostrami in 3D tre vasi di forma diversa su una mensola di legno lunga 1 m: un'anfora alta 40 cm, una ciotola larga 30 cm e un vaso cilindrico stretto alto 30 cm. Varianti: luce da studio, sera.",
  "Disegna in 3D il bagno: 2 × 2,5 m, box doccia in vetro 80 × 80 in un angolo, lavabo sospeso 60 cm, wc, specchio sopra il lavabo. Varianti: senza box doccia, vista dall'alto, sera.",
  "A 3D model of my living room, 5 × 4 m, a sofa, a rug and a bookshelf; top view and evening.",
];

// The physics bench prompts, plus English and short follow-ups.
const MOTION = [
  "Fammi in 3D una palla da basket che rimbalza: la lascio cadere da 2 m su un pavimento.",
  "In 3D una fila di 8 tessere del domino in piedi su un tavolo: spingo la prima e cadono tutte.",
  "Modello 3D di una porta 90 × 210 cm su un cardine: la spingo e ruota fino a 90 gradi.",
  "In 3D una pila di 6 scatole di cartone colpita da una palla lanciata di lato.",
  "Una palla che rotola giù da una rampa inclinata di 30 gradi e poi sul pavimento, in 3D con la fisica.",
  "Un pendolo in 3D: una sfera appesa a un'asta da 1 m su un perno, lasciata andare di lato.",
  "A ball that bounces on the floor, in 3D",
  "Show a stack of crates falling over",
  "make the dominoes topple",
  "a swinging gate on a hinge",
  "Simulate gravity on these boxes",
  "ora falla cadere",
  "aggiungi la gravità",
  // Review round 2, F1: plain move/animate requests.
  "fai muovere la palla in 3D",
  "una palla 3D che si muove",
  "animala",
  "make it move in 3D",
  "animate the 3D scene",
  "a 3D car moving along the road",
  "rendi la scena animata",
];

describe("asksForMotion", () => {
  test("no static scene prompt asks for motion (zero extra tokens)", () => {
    for (const text of STATIC)
      expect({ text, motion: asksForMotion(text) }).toEqual({ text, motion: false });
  });

  test("every motion prompt does", () => {
    for (const text of MOTION)
      expect({ text, motion: asksForMotion(text) }).toEqual({ text, motion: true });
  });

  test("a word only CONTAINING a stem is not motion (letters on both sides count)", () => {
    for (const text of [
      "un cadenzato ritmo",
      "the rollout plan",
      "uno scaffale ribaltabile? no: fisso",
      "a drop-down menu",
      "disegna in 3D un animale",
      "removed the lamp",
    ]) {
      expect({ text, motion: asksForMotion(text) }).toEqual({ text, motion: false });
    }
  });
});

describe("conversationAsksForMotion", () => {
  const msg = (role: ChatMessage["role"], content: string): ChatMessage => ({ role, content });

  test("any USER message counts, earlier turns included (the tool stays once asked)", () => {
    expect(
      conversationAsksForMotion([
        msg("user", "una palla in 3D che rimbalza"),
        msg("user", "rendila rossa"),
      ]),
    ).toBe(true);
  });

  test("motion words count only in a 3D conversation: a coding session never brings the tool in", () => {
    expect(
      conversationAsksForMotion([
        msg("user", "git push fails and the app crashes"),
        msg("user", "drop the table, then roll back"),
      ]),
    ).toBe(false);
    expect(conversationAsksForMotion([msg("user", "una palla che rimbalza")])).toBe(false);
  });

  test("a follow-up after a drawn scene counts, with no «3D» in its text", () => {
    const drawn: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "scene3d", arguments: "{}" }],
    };
    expect(
      conversationAsksForMotion([
        msg("user", "un tavolo con delle scatole"),
        drawn,
        msg("user", "ora falle cadere"),
      ]),
    ).toBe(true);
  });

  test("only user messages: a system prompt, a tool result or an answer about falling never count", () => {
    expect(
      conversationAsksForMotion([
        msg("system", "things that fall, bounce, roll or swing"),
        msg("user", "una stanza 4 × 3 m"),
        msg("assistant", "the ball falls and bounces"),
        msg("tool", "physics: bodies fall under gravity"),
      ]),
    ).toBe(false);
  });

  test("a scene3d result carrying the physics pointer brings the tool in (never a dead end)", () => {
    const call = (id: string, name: string): ChatMessage => ({
      role: "assistant",
      content: "",
      toolCalls: [{ id, name, arguments: "{}" }],
    });
    const result = (toolCallId: string, content: string): ChatMessage => ({
      role: "tool",
      content,
      toolCallId,
    });
    const failed = `physics.bodies[0]: unknown id\n${PHYSICS_POINTER}`;
    const room = msg("user", "una stanza in 3D");
    expect(conversationAsksForMotion([room, call("c1", "scene3d"), result("c1", failed)])).toBe(
      true,
    );
    // The same text in another tool's result (a file read of the source) never counts.
    expect(conversationAsksForMotion([room, call("c2", "fs_read"), result("c2", failed)])).toBe(
      false,
    );
    // A scene3d result without the pointer does not either.
    expect(
      conversationAsksForMotion([room, call("c3", "scene3d"), result("c3", "objects[0]: bad")]),
    ).toBe(false);
  });

  // docs/eval/scene3d-motion.md: mechanism words open the same gate.
  test("mechanism requests in a 3D conversation bring the tools in", () => {
    for (const text of [
      "due ingranaggi che girano in 3D",
      "a 3D fan at 120 rpm",
      "un ventilatore 3D a 120 giri al minuto",
      "in 3D un albero motore a 3000 giri/min",
      "a spinning 3D wheel",
    ]) {
      expect({ text, offered: conversationAsksForMotion([msg("user", text)]) }).toEqual({
        text,
        offered: true,
      });
    }
  });

  test("the spiral staircase («ruotano di 27°») and «git push» never do", () => {
    // Mutation: add "ruot\\p{L}*" to MOTION_WORDS → the spiral prompt opens the gate.
    const spiral = STATIC.find((s) => s.includes("ruotano")) ?? "";
    expect(spiral).not.toBe("");
    expect(conversationAsksForMotion([msg("user", spiral)])).toBe(false);
    expect(conversationAsksForMotion([msg("user", "git push in 3D")])).toBe(true); // push = physics
    expect(conversationAsksForMotion([msg("user", "git push, the firmware turns at 3000")])).toBe(
      false,
    );
    expect(conversationAsksForMotion([msg("user", "il server gira lento")])).toBe(false);
  });

  test("a scene3d result carrying the motion pointer brings the tools in", () => {
    const tool: ChatMessage = {
      role: "tool",
      content: `motion.v: bad\n${MOTION_POINTER}`,
      toolCallId: "m1",
    };
    const call: ChatMessage = {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "m1", name: "scene3d", arguments: "{}" }],
    };
    expect(conversationAsksForMotion([msg("user", "una stanza in 3D"), call, tool])).toBe(true);
  });

  test("an empty conversation does not", () => {
    expect(conversationAsksForMotion([])).toBe(false);
  });
});

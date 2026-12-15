/**
 * The JSON Schema the model is offered for `scene3d` (draft 2020-12), written by
 * hand: the model reads it, so descriptions matter more than a derived guard.
 * The validator owns every real rule; this only has to steer the first try.
 */
const vec3 = { $ref: "#/$defs/vec3" };

export const SCENE3D_JSON_SCHEMA: Record<string, unknown> = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "scene3d v1",
  type: "object",
  required: ["v", "title", "objects"],
  additionalProperties: false,
  properties: {
    v: {
      type: "integer",
      const: 1,
      description: "Format version, always the number 1 (not a string).",
    },
    title: { type: "string", minLength: 1, maxLength: 80 },
    units: { const: "m", description: "Always metres." },
    objects: { type: "array", minItems: 1, maxItems: 500, items: { $ref: "#/$defs/object" } },
    materials: {
      type: "object",
      description: "Named materials; objects refer to them by name.",
      additionalProperties: { $ref: "#/$defs/material" },
    },
    lights: { $ref: "#/$defs/lights" },
    camera: { $ref: "#/$defs/camera" },
    dimensions: {
      type: "array",
      maxItems: 50,
      items: {
        type: "object",
        required: ["from", "to", "label"],
        additionalProperties: false,
        properties: {
          from: vec3,
          to: vec3,
          label: { type: "string", minLength: 1, maxLength: 80 },
          for: {
            type: "string",
            description:
              "Id of the object this measure belongs to: it hides whenever that object is hidden.",
          },
        },
      },
    },
    labels: {
      type: "array",
      maxItems: 50,
      items: {
        type: "object",
        required: ["at", "text"],
        additionalProperties: false,
        properties: {
          at: vec3,
          text: { type: "string", minLength: 1, maxLength: 80 },
          for: {
            type: "string",
            description:
              "Id of the object this label names: it hides whenever that object is hidden.",
          },
        },
      },
    },
    variants: {
      type: "array",
      maxItems: 12,
      description:
        "Exclusive presets: the user picks ONE at a time; each is a full set of overrides on the base scene. One per view the user asked for; add a combination only if asked.",
      items: { $ref: "#/$defs/variant" },
    },
    physics: { description: "Reserved for a later version; ignored in v1." },
  },
  $defs: {
    num: { type: "number", minimum: -10000, maximum: 10000 },
    pos: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
    vec2: { type: "array", items: { $ref: "#/$defs/num" }, minItems: 2, maxItems: 2 },
    vec3: { type: "array", items: { $ref: "#/$defs/num" }, minItems: 3, maxItems: 3 },
    profile: { type: "array", items: { $ref: "#/$defs/vec2" }, minItems: 2, maxItems: 64 },
    color: { type: "string", pattern: "^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$" },
    material: {
      type: "object",
      required: ["color"],
      additionalProperties: false,
      properties: {
        color: { $ref: "#/$defs/color" },
        roughness: { type: "number", minimum: 0, maximum: 1 },
        metalness: { type: "number", minimum: 0, maximum: 1 },
        opacity: { type: "number", minimum: 0, maximum: 1 },
      },
    },
    lights: {
      type: "object",
      additionalProperties: false,
      properties: {
        preset: { enum: ["day", "evening", "night", "studio"] },
        extra: {
          type: "array",
          maxItems: 8,
          items: {
            type: "object",
            required: ["type", "at"],
            additionalProperties: false,
            properties: {
              type: { enum: ["directional", "point"] },
              at: vec3,
              color: { $ref: "#/$defs/color" },
              intensity: { type: "number", minimum: 0, maximum: 100 },
            },
          },
        },
      },
    },
    camera: {
      type: "object",
      required: ["position", "target"],
      additionalProperties: false,
      properties: { position: vec3, target: vec3 },
    },
    variant: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: 24 },
        show: { type: "array", items: { type: "string" } },
        hide: { type: "array", items: { type: "string" } },
        materials: {
          type: "object",
          description: "Object id → material name to use in this variant.",
          additionalProperties: { type: "string" },
        },
        lights: { $ref: "#/$defs/lights" },
        camera: { $ref: "#/$defs/camera" },
      },
    },
    object: {
      type: "object",
      required: ["type"],
      properties: {
        id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,40}$" },
        type: { enum: ["box", "cylinder", "sphere", "plane", "extrusion", "lathe", "group"] },
        at: { $ref: "#/$defs/vec3", description: "Position in metres; y is up, the floor is y=0." },
        rotate: { $ref: "#/$defs/vec3", description: "Rotation in DEGREES around x, y, z." },
        material: { type: "string", description: "A name from materials." },
        hidden: {
          type: "boolean",
          description: "Hidden in the base scene (a variant can show it).",
        },
        wall: {
          type: "boolean",
          description:
            "A vertical wall of a room: the viewer cuts it away when it faces the camera, so the inside stays visible.",
        },
        size: {
          type: "array",
          items: { $ref: "#/$defs/num" },
          minItems: 2,
          maxItems: 3,
          description: "box: [w,h,d]; plane: [w,d].",
        },
        radius: { $ref: "#/$defs/pos" },
        radiusTop: { type: "number", minimum: 0, maximum: 10000 },
        radiusBottom: { type: "number", minimum: 0, maximum: 10000 },
        height: { $ref: "#/$defs/pos" },
        segments: { type: "integer", minimum: 3, maximum: 64 },
        profile: { $ref: "#/$defs/profile" },
        holes: { type: "array", maxItems: 16, items: { $ref: "#/$defs/profile" } },
        depth: { $ref: "#/$defs/pos" },
        children: { type: "array", items: { $ref: "#/$defs/object" } },
      },
      additionalProperties: false,
    },
  },
};

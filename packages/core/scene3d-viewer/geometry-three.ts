/**
 * `PrimitiveParams` → a three.js geometry, in its LOCAL frame (spec.ts's
 * conventions). DOM-free, so `test/scene3d-primitives.test.ts` builds the very
 * geometry the page draws and checks its bounds against `objectBounds`.
 */
import {
  BoxGeometry,
  type BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Path,
  PlaneGeometry,
  Shape,
  SphereGeometry,
  Vector2,
} from "three";
import type { PrimitiveParams } from "../src/scene3d/view.ts";

export function geometryFor(p: PrimitiveParams): BufferGeometry {
  switch (p.kind) {
    case "box":
      return new BoxGeometry(p.width, p.height, p.depth);
    case "sphere":
      return new SphereGeometry(p.radius, p.widthSegments, p.heightSegments);
    case "cylinder":
      return new CylinderGeometry(p.radiusTop, p.radiusBottom, p.height, p.radialSegments);
    case "plane": {
      const g = new PlaneGeometry(p.width, p.depth);
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case "extrusion": {
      const shape = new Shape(p.profile.map(([x, y]) => new Vector2(x, y)));
      for (const hole of p.holes) {
        shape.holes.push(new Path(hole.map(([x, y]) => new Vector2(x, y))));
      }
      return new ExtrudeGeometry(shape, { depth: p.depth, bevelEnabled: false });
    }
    case "lathe":
      return new LatheGeometry(
        p.profile.map(([r, y]) => new Vector2(r, y)),
        p.segments,
      );
  }
}

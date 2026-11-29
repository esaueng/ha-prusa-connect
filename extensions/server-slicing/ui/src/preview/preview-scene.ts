// The Preview's 3D view: the toolpath of a sliced plate on the plate's own
// bed and camera. Every extrusion is one instance of a small box, as wide and
// as tall as the extrusion, which the vertex shader stretches from the
// segment's start to its end. The segments are cut into chunks of a fixed
// count, each one draw, so the GPU works on the chunks the visible layers
// touch and no others. A change of the visible layers or of the colours moves
// a uniform or one array, never the geometry. Travel moves are lines.
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  GLSL3,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LineBasicMaterial,
  LineSegments,
  type Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  Points,
  PointsMaterial,
  ShaderMaterial,
  Vector3,
} from 'three';

import type { STLBed } from '../api';
import {
  CSS2DObject,
  CSS2DRenderer,
} from 'three/addons/renderers/CSS2DRenderer.js';

import { stageOn } from '../plate/stage';
import {
  featureTable,
  linearOf,
  linearOfHex,
  MARKER_COLOURS,
  RANGE_COLOURS,
  TOOL_COLOURS,
} from './palette';
import { isRange, type Range, type Scheme } from './schemes';
import {
  FEATURES,
  lowerBound,
  segmentCount,
  TRAVEL,
  type Toolpath,
} from './toolpath';

/** Above this many visible segments, each is drawn as a flat strip. */
export const LOD_SEGMENTS = 1_500_000;
/** The segments one draw takes. A draw may also cover the start of a chunk. */
export const CHUNK_SEGMENTS = 65_536;
/** How dark the layers under the current one are while the sliders are moved. */
const DIM = 0.62;
const MARKER_PX = 6;
/** How the shader colours a scheme: by kind, on the range, or by tool. */
const SCHEME_IDS: Partial<Record<Scheme, number>> = { feature: 0, tool: 2 };
const TOOL_TOOLS = 8;

export interface Visible {
  /** The first visible segment, the first of the bottom layer. */
  readonly first: number;
  /** The first segment of the current layer, the top one. */
  readonly topStart: number;
  /** The last visible segment. */
  readonly last: number;
  /** One bit per kind; a set bit hides it. */
  readonly hidden: number;
  readonly travel: boolean;
  readonly retractions: boolean;
  readonly seams: boolean;
  /** Draws the layers under the current one darker. */
  readonly highlight: boolean;
}

export interface GhostMesh {
  readonly geometry: BufferGeometry;
  readonly matrix: Matrix4;
}

/** One object the G-code labels, and the middle of its outline on the bed. */
export interface ObjectLabel {
  readonly id: number;
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

export interface PreviewView {
  bed(bed: STLBed): void;
  view(top: boolean): void;
  toolpath(path: Toolpath | undefined): void;
  colours(scheme: Scheme, values: Float32Array, range: Range): void;
  visible(visible: Visible): void;
  /** Where the nozzle is drawn, or undefined to draw none. */
  tool(at: { x: number; y: number; z: number } | undefined): void;
  model(meshes: readonly GhostMesh[], shown: boolean): void;
  /**
   * Names each object the G-code labels, at its place on the bed, over the
   * view. An empty list draws none.
   */
  labels(labels: readonly ObjectLabel[]): void;
  /** Which geometry draws the extrusions, for a test. */
  readonly detail: 'box' | 'strip';
  /** How many instances the extrusions' draws submit, for a test. */
  readonly drawn: number;
  dispose(): void;
}

const VERTEX = /* glsl */ `
in vec3 a_start;
in vec3 a_end;
in float a_width;
in float a_height;
in float a_kind;
in float a_value;
uniform int u_base;
uniform int u_first;
uniform int u_topStart;
uniform int u_last;
uniform int u_hidden;
uniform int u_scheme;
uniform vec2 u_range;
uniform float u_dim;
uniform vec3 u_features[15];
uniform vec3 u_gradient[10];
uniform vec3 u_tools[${String(TOOL_TOOLS)}];
out vec3 v_colour;

const vec3 LIGHT = normalize(vec3(-0.35, -0.55, 0.76));

void main() {
  int id = u_base + gl_InstanceID;
  int kind = int(a_kind + 0.5);
  if (kind == 0 || id < u_first || id > u_last || ((u_hidden >> kind) & 1) == 1) {
    // Past the far plane, so the whole box is clipped away.
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    v_colour = vec3(0.0);
    return;
  }
  vec3 d = a_end - a_start;
  float len = length(d.xy);
  vec2 dir = len > 1e-5 ? d.xy / len : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  // Each end reaches half a width further, so the corners of a path close.
  float reach = a_width * 0.5;
  float along = mix(-reach, len + reach, position.x);
  float share = len > 1e-5 ? clamp(along / len, 0.0, 1.0) : position.x;
  vec3 centre = vec3(a_start.xy + dir * along, mix(a_start.z, a_end.z, share));
  vec3 world = centre + vec3(side * (position.y * a_width), position.z * a_height);
  vec3 n = vec3(dir * normal.x + side * normal.y, normal.z);

  vec3 colour;
  if (u_scheme == 0) {
    colour = u_features[kind];
  } else if (u_scheme == 2) {
    colour = u_tools[int(a_value + 0.5) % ${String(TOOL_TOOLS)}];
  } else {
    float span = u_range.y - u_range.x;
    float t = span > 0.0 ? clamp((a_value - u_range.x) / span, 0.0, 1.0) : 0.5;
    float f = t * 9.0;
    int step = int(floor(f));
    colour = mix(u_gradient[step], u_gradient[min(step + 1, 9)], f - float(step));
  }
  float light = 0.5 + 0.5 * max(dot(n, LIGHT), 0.0) + 0.12 * max(-n.z, 0.0);
  v_colour = colour * light * (id < u_topStart ? u_dim : 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
in vec3 v_colour;
out vec4 fragColour;
void main() {
  fragColour = linearToOutputTexel(vec4(v_colour, 1.0));
}
`;

/**
 * The box one extrusion is drawn as: x from 0 at the start to 1 at the end,
 * y across from -0.5 to 0.5, z from the top at 0 down to -1.
 */
const boxGeometry = (): InstancedBufferGeometry => {
  const faces: readonly (readonly [number[][], number[]])[] = [
    [
      [
        [0, -0.5, 0],
        [1, -0.5, 0],
        [1, 0.5, 0],
        [0, 0.5, 0],
      ],
      [0, 0, 1],
    ],
    [
      [
        [0, 0.5, -1],
        [1, 0.5, -1],
        [1, -0.5, -1],
        [0, -0.5, -1],
      ],
      [0, 0, -1],
    ],
    [
      [
        [0, 0.5, 0],
        [1, 0.5, 0],
        [1, 0.5, -1],
        [0, 0.5, -1],
      ],
      [0, 1, 0],
    ],
    [
      [
        [0, -0.5, -1],
        [1, -0.5, -1],
        [1, -0.5, 0],
        [0, -0.5, 0],
      ],
      [0, -1, 0],
    ],
    [
      [
        [0, -0.5, -1],
        [0, -0.5, 0],
        [0, 0.5, 0],
        [0, 0.5, -1],
      ],
      [-1, 0, 0],
    ],
    [
      [
        [1, 0.5, -1],
        [1, 0.5, 0],
        [1, -0.5, 0],
        [1, -0.5, -1],
      ],
      [1, 0, 0],
    ],
  ];
  return quads(faces);
};

/** The top face alone, for a print too large to draw every side of. */
const stripGeometry = (): InstancedBufferGeometry =>
  quads([
    [
      [
        [0, -0.5, 0],
        [1, -0.5, 0],
        [1, 0.5, 0],
        [0, 0.5, 0],
      ],
      [0, 0, 1],
    ],
  ]);

const quads = (
  faces: readonly (readonly [number[][], number[]])[],
): InstancedBufferGeometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  for (const [corners, normal] of faces) {
    const base = positions.length / 3;
    for (const corner of corners) {
      positions.push(...corner);
      normals.push(...normal);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(positions), 3),
  );
  geometry.setAttribute(
    'normal',
    new BufferAttribute(new Float32Array(normals), 3),
  );
  geometry.setIndex(index);
  return geometry;
};

const CUSTOM = FEATURES.indexOf('custom') + 1;

/** The box around the extrusions, leaving out the custom G-code. */
const boxOf = (path: Toolpath): Box3 => {
  const box = new Box3();
  const point = new Vector3();
  path.kinds.forEach((kind, at) => {
    if (kind === TRAVEL || kind === CUSTOM) return;
    for (const end of [at, at + 1]) {
      point.fromArray(path.points, end * 3);
      box.expandByPoint(point);
    }
  });
  return box;
};

const colourOf = (rgb: readonly [number, number, number]): Color =>
  new Color(rgb[0], rgb[1], rgb[2]);

/** The markers at some points of the path, with a sorted index to range them. */
interface Markers {
  readonly points: Points;
  readonly keys: Uint32Array;
}

export const previewScene = (canvas: HTMLCanvasElement): PreviewView => {
  // The labels are page elements over the canvas, placed by the camera on
  // every frame; text drawn into the scene would be blurred and untranslatable.
  const labelLayer = new CSS2DRenderer();
  labelLayer.domElement.className = 'absolute inset-0';
  // CSS2DRenderer writes its own inline style on the layer, which a class
  // cannot outrank, so the layer lets the pointer through the same way.
  labelLayer.domElement.style.pointerEvents = 'none';
  labelLayer.domElement.setAttribute('data-part', 'object-labels');
  canvas.parentElement?.append(labelLayer.domElement);
  const labelGroup = new Group();
  const stage = stageOn(canvas, () => {
    if (labelGroup.children.length === 0) return;
    labelLayer.setSize(canvas.clientWidth, canvas.clientHeight);
    labelLayer.render(stage.scene, stage.camera);
  });
  const { scene, draw } = stage;
  scene.add(labelGroup);
  const toolColours = new Float32Array(TOOL_TOOLS * 3);
  // The uniforms every chunk shares. Each chunk's material holds these same
  // objects and a first segment of its own, so one write reaches them all.
  const uniforms: Record<string, { value: unknown }> = {
    u_first: { value: 0 },
    u_topStart: { value: 0 },
    u_last: { value: -1 },
    u_hidden: { value: 0 },
    u_scheme: { value: 0 },
    u_range: { value: [0, 1] },
    u_dim: { value: 1 },
    u_features: { value: featureTable() },
    u_gradient: {
      value: Float32Array.from(RANGE_COLOURS.flatMap((one) => linearOf(one))),
    },
    u_tools: { value: toolColours },
  };
  const set = (name: string, value: unknown): void => {
    const uniform = uniforms[name];
    if (uniform) uniform.value = value;
  };

  /**
   * One draw of the extrusions: segments `start` to `end`. Its geometries are
   * made for each toolpath, because three.js counts the instances a geometry
   * can draw once, from the first arrays it was given.
   */
  interface Chunk {
    readonly start: number;
    readonly end: number;
    readonly box: InstancedBufferGeometry;
    readonly strip: InstancedBufferGeometry;
    readonly values: InstancedBufferAttribute;
    readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  }
  let chunks: Chunk[] = [];
  /** Each segment's number in the scheme; every chunk reads a part of it. */
  let schemeValues = new Float32Array();
  let drawn = 0;
  const extrusions = new Group();

  const travelMaterial = new LineBasicMaterial({
    color: colourOf(linearOf(MARKER_COLOURS.travel)),
  });
  const travelLines = new LineSegments(new BufferGeometry(), travelMaterial);
  travelLines.frustumCulled = false;
  let travelKeys = new Uint32Array();

  const markerMaterial = (
    colour: keyof typeof MARKER_COLOURS,
  ): PointsMaterial =>
    new PointsMaterial({
      color: colourOf(linearOf(MARKER_COLOURS[colour])),
      size: MARKER_PX,
      sizeAttenuation: false,
    });
  const markerMaterials = {
    retraction: markerMaterial('retraction'),
    unretraction: markerMaterial('unretraction'),
    seam: markerMaterial('seam'),
  };
  const emptyMarkers = (kind: keyof typeof markerMaterials): Markers => ({
    points: new Points(new BufferGeometry(), markerMaterials[kind]),
    keys: new Uint32Array(),
  });
  let retractions = emptyMarkers('retraction');
  let unretractions = emptyMarkers('unretraction');
  let seams = emptyMarkers('seam');

  const nozzle = new Mesh(
    new ConeGeometry(1.2, 3, 16),
    new MeshPhongMaterial({ color: colourOf(linearOf(MARKER_COLOURS.tool)) }),
  );
  // The cone points down, its tip at the nozzle's position.
  nozzle.rotation.x = -Math.PI / 2;
  nozzle.geometry.translate(0, -1.5, 0);
  nozzle.visible = false;

  const ghostMaterial = new MeshBasicMaterial({
    color: 0x8a96a3,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
  });
  const ghost = new Group();
  ghost.renderOrder = 1;

  const markerGroup = new Group();
  markerGroup.add(retractions.points, unretractions.points, seams.points);
  scene.add(extrusions, travelLines, markerGroup, nozzle, ghost);

  let path: Toolpath | undefined;
  let visible: Visible | undefined;
  let top = false;
  /** The extrusions of the print, without the start G-code's purge line. */
  const printBox = new Box3();
  let detail: 'box' | 'strip' = 'box';

  const markersAt = (
    kind: keyof typeof markerMaterials,
    keys: Uint32Array,
    pointOf: (key: number) => number,
    from: Toolpath,
  ): Markers => {
    const positions = new Float32Array(keys.length * 3);
    keys.forEach((key, at) => {
      const point = pointOf(key) * 3;
      positions[at * 3] = from.points[point] ?? 0;
      positions[at * 3 + 1] = from.points[point + 1] ?? 0;
      positions[at * 3 + 2] = from.points[point + 2] ?? 0;
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    const points = new Points(geometry, markerMaterials[kind]);
    points.frustumCulled = false;
    return { points, keys };
  };

  const replaceMarkers = (next: Toolpath | undefined): void => {
    for (const old of [retractions, unretractions, seams]) {
      markerGroup.remove(old.points);
      old.points.geometry.dispose();
    }
    if (!next) {
      retractions = emptyMarkers('retraction');
      unretractions = emptyMarkers('unretraction');
      seams = emptyMarkers('seam');
    } else {
      retractions = markersAt('retraction', next.retractions, (p) => p, next);
      unretractions = markersAt(
        'unretraction',
        next.unretractions,
        (p) => p,
        next,
      );
      seams = markersAt('seam', next.seams, (s) => s, next);
    }
    markerGroup.add(retractions.points, unretractions.points, seams.points);
  };

  /** Shows the keys in `[from, to)` of a sorted marker list. */
  const range = (
    markers: Markers,
    from: number,
    to: number,
    on: boolean,
  ): void => {
    const start = lowerBound(markers.keys, from);
    const end = lowerBound(markers.keys, to);
    markers.points.geometry.setDrawRange(start, Math.max(0, end - start));
    markers.points.visible = on && end > start;
  };

  const apply = (): void => {
    if (!path || !visible) return;
    const { first, topStart, last } = visible;
    set('u_first', first);
    set('u_topStart', topStart);
    set('u_last', last);
    set('u_hidden', visible.hidden);
    set('u_dim', visible.highlight ? DIM : 1);
    detail = last - first + 1 > LOD_SEGMENTS ? 'strip' : 'box';
    drawn = 0;
    for (const chunk of chunks) {
      const shown = chunk.end > first && chunk.start <= last && last >= first;
      chunk.mesh.visible = shown;
      if (!shown) continue;
      chunk.mesh.geometry = detail === 'box' ? chunk.box : chunk.strip;
      // Instances past the last visible one are not submitted; those before
      // the first, in the chunk the range starts in, the shader drops.
      chunk.mesh.geometry.instanceCount =
        Math.min(chunk.end, last + 1) - chunk.start;
      drawn += chunk.mesh.geometry.instanceCount;
    }

    const travelFrom = lowerBound(travelKeys, first);
    const travelTo = lowerBound(travelKeys, last + 1);
    travelLines.geometry.setDrawRange(
      travelFrom * 2,
      Math.max(0, travelTo - travelFrom) * 2,
    );
    travelLines.visible = visible.travel && travelTo > travelFrom;
    // A retraction at point p happened after segment p - 1.
    range(retractions, first, last + 2, visible.retractions);
    range(unretractions, first, last + 2, visible.retractions);
    range(seams, first, last + 1, visible.seams);
    draw();
  };

  const disposeChunks = (): void => {
    for (const chunk of chunks) {
      extrusions.remove(chunk.mesh);
      chunk.box.dispose();
      chunk.strip.dispose();
      chunk.mesh.material.dispose();
    }
    chunks = [];
  };

  /** Segments `start` to `end` as one draw, reading views of the arrays. */
  const chunkOf = (from: Toolpath, start: number, end: number): Chunk => {
    const box = boxGeometry();
    const strip = stripGeometry();
    // Segment i runs from point i to point i + 1, so the start and the end
    // are one array read at two offsets.
    const points = new InstancedInterleavedBuffer(
      from.points.subarray(start * 3, (end + 1) * 3),
      3,
      1,
    );
    const valueAttribute = new InstancedBufferAttribute(
      schemeValues.subarray(start, end),
      1,
    );
    const columns = {
      a_width: new InstancedBufferAttribute(
        from.widths.subarray(start, end),
        1,
      ),
      a_height: new InstancedBufferAttribute(
        from.heights.subarray(start, end),
        1,
      ),
      a_kind: new InstancedBufferAttribute(from.kinds.subarray(start, end), 1),
      a_value: valueAttribute,
    };
    for (const geometry of [box, strip]) {
      geometry.setAttribute(
        'a_start',
        new InterleavedBufferAttribute(points, 3, 0),
      );
      geometry.setAttribute(
        'a_end',
        new InterleavedBufferAttribute(points, 3, 3),
      );
      for (const [name, attribute] of Object.entries(columns))
        geometry.setAttribute(name, attribute);
    }
    const material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: DoubleSide,
      uniforms: { ...uniforms, u_base: { value: start } },
    });
    const mesh = new Mesh(box, material);
    // The geometry is one box at the origin; the shader places every copy.
    mesh.frustumCulled = false;
    mesh.visible = false;
    extrusions.add(mesh);
    return { start, end, box, strip, values: valueAttribute, mesh };
  };

  return {
    bed(bed) {
      if (stage.bed(bed)) stage.fit(top, printBox);
    },
    view(next) {
      top = next;
      stage.fit(top, printBox);
    },
    toolpath(next) {
      path = next;
      printBox.copy(next ? boxOf(next) : new Box3());
      stage.fit(top, printBox);
      replaceMarkers(next);
      disposeChunks();
      drawn = 0;
      travelLines.geometry.dispose();
      travelLines.geometry = new BufferGeometry();
      travelKeys = new Uint32Array();
      if (!next || segmentCount(next) === 0) {
        travelLines.visible = false;
        draw();
        return;
      }
      // The scheme's numbers are copied into this one array, so a change of
      // scheme uploads it again and allocates nothing on the GPU.
      schemeValues = new Float32Array(segmentCount(next));
      for (let start = 0; start < segmentCount(next); start += CHUNK_SEGMENTS)
        chunks.push(
          chunkOf(
            next,
            start,
            Math.min(segmentCount(next), start + CHUNK_SEGMENTS),
          ),
        );

      const lines = new Uint32Array(next.travels.length * 2);
      next.travels.forEach((segment, at) => {
        lines[at * 2] = segment;
        lines[at * 2 + 1] = segment + 1;
      });
      const travel = new BufferGeometry();
      travel.setAttribute('position', new BufferAttribute(next.points, 3));
      travel.setIndex(new BufferAttribute(lines, 1));
      travelLines.geometry = travel;
      travelKeys = next.travels;

      toolColours.fill(0);
      for (let tool = 0; tool < TOOL_TOOLS; tool += 1) {
        const named = next.summary.colours[tool];
        const fallback = TOOL_COLOURS[tool] ?? [0.7, 0, 0];
        toolColours.set(
          named ? linearOfHex(named) : linearOf(fallback),
          tool * 3,
        );
      }
      apply();
    },
    colours(scheme, values, valueRange) {
      if (!path || values.length !== segmentCount(path)) return;
      set('u_scheme', SCHEME_IDS[scheme] ?? 1);
      set(
        'u_range',
        isRange(scheme) ? [valueRange.min, valueRange.max] : [0, 1],
      );
      schemeValues.set(values);
      for (const chunk of chunks) chunk.values.needsUpdate = true;
      draw();
    },
    visible(next) {
      visible = next;
      apply();
    },
    tool(at) {
      nozzle.visible = at !== undefined;
      if (at) nozzle.position.set(at.x, at.y, at.z);
      draw();
    },
    model(meshes, shown) {
      for (const child of [...ghost.children]) ghost.remove(child);
      for (const mesh of meshes) {
        const part = new Mesh(mesh.geometry, ghostMaterial);
        part.matrixAutoUpdate = false;
        part.matrix.copy(mesh.matrix);
        ghost.add(part);
      }
      ghost.visible = shown;
      draw();
    },
    get detail() {
      return detail;
    },
    get drawn() {
      return drawn;
    },
    dispose() {
      disposeChunks();
      travelLines.geometry.dispose();
      for (const markers of [retractions, unretractions, seams])
        markers.points.geometry.dispose();
      nozzle.geometry.dispose();
      for (const one of [
        travelMaterial,
        ...Object.values(markerMaterials),
        nozzle.material,
        ghostMaterial,
      ])
        one.dispose();
      for (const label of [...labelGroup.children]) label.removeFromParent();
      labelLayer.domElement.remove();
      stage.dispose();
    },
    labels(labels) {
      for (const label of [...labelGroup.children]) label.removeFromParent();
      for (const { id, name, x, y } of labels) {
        const element = document.createElement('span');
        element.className =
          'rounded-badge border border-border bg-card/90 px-1.5 py-0.5 font-mono text-xs text-foreground';
        element.textContent = name;
        element.dataset.object = String(id);
        const label = new CSS2DObject(element);
        label.position.set(x, y, 0);
        labelGroup.add(label);
      }
      // A label taken away leaves its element behind until the next render.
      labelLayer.domElement.replaceChildren();
      draw();
    },
  };
};

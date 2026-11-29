import {
  BackSide,
  BoxGeometry,
  DoubleSide,
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  FrontSide,
  type Intersection,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  Ray,
  Raycaster,
  type Side,
  SphereGeometry,
  TorusKnotGeometry,
  Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';

import { buildTree, nearestHit, raycastByTree, treeOf } from './triangle-tree';

/** A random number generator with a seed, so a failure repeats. */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

const meshOf = (geometry: BufferGeometry, side: Side, matrix: Matrix4) => {
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side }));
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(matrix);
  mesh.updateMatrixWorld(true);
  return mesh;
};

const nearest = (
  mesh: Mesh,
  raycaster: Raycaster,
): Intersection | undefined => {
  const all: Intersection[] = [];
  mesh.raycast(raycaster, all);
  return all.sort((one, other) => one.distance - other.distance)[0];
};

const geometries: [string, () => BufferGeometry][] = [
  ['a sphere, indexed', () => new SphereGeometry(20, 48, 32)],
  [
    'a torus knot, unindexed',
    () => new TorusKnotGeometry(15, 4, 128, 16).toNonIndexed(),
  ],
  ['a box', () => new BoxGeometry(10, 20, 30)],
];

const matrices: [string, Matrix4][] = [
  ['as it is', new Matrix4()],
  [
    'moved, turned and scaled',
    new Matrix4().compose(
      new Vector3(100, 80, 15),
      new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 0.7),
      new Vector3(1.5, 0.5, 2),
    ),
  ],
  ['mirrored', new Matrix4().makeScale(-1, 1, 1).setPosition(50, 50, 0)],
];

describe('the triangle tree', () => {
  for (const [name, make] of geometries)
    for (const [placed, matrix] of matrices)
      for (const side of [FrontSide, BackSide, DoubleSide])
        it(`finds the triangle three.js finds: ${name}, ${placed}, side ${String(side)}`, () => {
          const geometry = make();
          const plain = meshOf(geometry, side, matrix);
          const fast = meshOf(geometry, side, matrix);
          fast.raycast = raycastByTree;
          const random = seeded(7 + side);
          const centre = new Vector3().setFromMatrixPosition(matrix);
          const raycaster = new Raycaster();
          let hits = 0;
          for (let ray = 0; ray < 400; ray += 1) {
            const from = new Vector3(
              random() - 0.5,
              random() - 0.5,
              random() - 0.5,
            )
              .normalize()
              .multiplyScalar(200)
              .add(centre);
            const towards = new Vector3(
              random() - 0.5,
              random() - 0.5,
              random() - 0.5,
            )
              .multiplyScalar(40)
              .add(centre);
            raycaster.set(from, towards.sub(from).normalize());
            const want = nearest(plain, raycaster);
            const got = nearest(fast, raycaster);
            expect(got === undefined).toBe(want === undefined);
            if (!want || !got) continue;
            hits += 1;
            expect(got.distance).toBeCloseTo(want.distance, 4);
            expect(got.point.distanceTo(want.point)).toBeLessThan(1e-4);
            // Two triangles may share the place a ray meets, on an edge.
            if (got.faceIndex !== want.faceIndex)
              expect(Math.abs(got.distance - want.distance)).toBeLessThan(1e-6);
            else {
              expect(got.face?.a).toBe(want.face?.a);
              expect(
                got.face?.normal.distanceTo(want.face?.normal ?? new Vector3()),
              ).toBeLessThan(1e-6);
            }
          }
          // The rays must test something.
          expect(hits).toBeGreaterThan(50);
        });

  it('holds triangles split one by one, as unevenly spaced ones are', () => {
    // Each triangle twice as far out as the one before: every split of the
    // middle of the centres peels one triangle off, and the tree has as
    // many leaves as triangles.
    const corners: number[] = [];
    for (let k = 0; k < 40; k += 1) {
      const x = 2 ** k / 1e6;
      corners.push(x, 0, 0, x + 1, 0, 0, x, 1, 0);
    }
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(corners, 3),
    );
    const tree = buildTree(geometry);
    expect([...tree.order].sort((a, b) => a - b)).toEqual([
      ...Array(40).keys(),
    ]);
    const mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({ side: DoubleSide }),
    );
    mesh.raycast = raycastByTree;
    mesh.updateMatrixWorld(true);
    const hits: Intersection[] = [];
    const last = 2 ** 39 / 1e6;
    mesh.raycast(
      new Raycaster(new Vector3(last, 0.2, 5), new Vector3(0, 0, -1)),
      hits,
    );
    expect(hits[0]?.faceIndex).toBe(39);
  });

  it('keeps the far bound of the raycaster, through a scaled matrix', () => {
    const mesh = meshOf(
      new BoxGeometry(10, 10, 10),
      FrontSide,
      new Matrix4().makeScale(3, 3, 3),
    );
    mesh.raycast = raycastByTree;
    const raycaster = new Raycaster(
      new Vector3(0, 0, 100),
      new Vector3(0, 0, -1),
    );
    raycaster.far = 80;
    expect(nearest(mesh, raycaster)).toBeUndefined();
    raycaster.far = 90;
    expect(nearest(mesh, raycaster)?.distance).toBeCloseTo(85, 5);
  });

  it('builds again once the corners change, and holds every triangle once', () => {
    const geometry = new BoxGeometry(10, 10, 10).toNonIndexed();
    const first = treeOf(geometry);
    expect(treeOf(geometry)).toBe(first);
    expect([...first.order].sort((x, y) => x - y)).toEqual([
      ...Array(12).keys(),
    ]);
    const position = geometry.getAttribute('position');
    if (!(position instanceof BufferAttribute)) throw new Error('no positions');
    position.setX(0, 99);
    position.needsUpdate = true;
    expect(treeOf(geometry)).not.toBe(first);
  });

  it('builds the tree of two million triangles in under two seconds', () => {
    const big = new SphereGeometry(50, 1000, 1000);
    const started = performance.now();
    const tree = buildTree(big);
    const took = performance.now() - started;
    expect(tree.order.length).toBe(1_998_000);
    expect(took).toBeLessThan(2000);

    // A ray that misses the mesh is answered from the root's box, and one
    // that meets it visits a few dozen nodes. Walking the whole tree takes
    // about 30 ms a ray here, so 1,000 rays of each would take half a minute.
    const ray = new Ray();
    const timed = (from: Vector3): number => {
      ray.set(from, new Vector3(0, 0, -1));
      const start = performance.now();
      for (let k = 0; k < 1000; k += 1)
        nearestHit(tree, ray, Infinity, true, false);
      return performance.now() - start;
    };
    expect(timed(new Vector3(500, 500, 500))).toBeLessThan(200);
    expect(timed(new Vector3(3, 4, 500))).toBeLessThan(200);
    expect(nearestHit(tree, ray, Infinity, true, false)).toBeDefined();
  });
});

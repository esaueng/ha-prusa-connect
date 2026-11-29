// The pictures a printer shows of a file, drawn from the plate in the
// browser. PrusaSlicer draws them with OpenGL, which its command line on a
// server cannot, so the page draws one PNG per size the printer preset asks
// for and stores it in the project. The server writes each into the G-code in
// the format the preset names (README.md, Pictures in the G-code).
import {
  AmbientLight,
  Box3,
  DirectionalLight,
  DoubleSide,
  Mesh,
  MeshPhongMaterial,
  OrthographicCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';

import type { PrinterPreset } from '../api';
import type { PlacedMesh } from '../views/prepare-panel/model';
import { PART } from './plate-scene';
import type { ZipEntry } from './zip-writer';

/** One picture a printer preset asks for. */
export type PictureSize = NonNullable<PrinterPreset['thumbnails']>[number];

/** Where the server reads the picture of one size in a project. */
export const pictureName = (width: number, height: number): string =>
  `Metadata/server-slicing/thumbnail-${String(width)}x${String(height)}.png`;

/** The share of a picture left clear around the parts, on each side. */
const MARGIN = 0.08;

/**
 * The direction the pictures look from, the same as the 3D view opens on:
 * from the front, a little to the right, and from above.
 */
const VIEW = new Vector3(0.25, -1.1, 0.8).normalize();

const pngOf = (canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('The browser drew no picture'));
        return;
      }
      void blob.arrayBuffer().then((buffer) => {
        resolve(new Uint8Array(buffer));
      }, reject);
    }, 'image/png');
  });

/**
 * Draws the placed parts at each size, on a clear ground, framed to fill the
 * picture. Each size is drawn on its own, as PrusaSlicer does, so a wide
 * picture is not a square one stretched. The answer is the project entries.
 * With no parts or no sizes it is empty, and so is it where the browser
 * gives no WebGL: a file without pictures still prints.
 */
export const drawPictures = async (
  meshes: readonly PlacedMesh[],
  sizes: readonly PictureSize[],
): Promise<ZipEntry[]> => {
  if (meshes.length === 0 || sizes.length === 0) return [];
  const canvas = document.createElement('canvas');
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
  } catch {
    return [];
  }
  const scene = new Scene();
  // Both sides, as a mirrored part's matrix turns its triangles over.
  const material = new MeshPhongMaterial({
    color: PART,
    shininess: 22,
    side: DoubleSide,
  });
  const box = new Box3();
  for (const placed of meshes) {
    const mesh = new Mesh(placed.geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(placed.matrix);
    mesh.updateMatrixWorld(true);
    scene.add(mesh);
    box.expandByObject(mesh);
  }
  const light = new DirectionalLight(0xffffff, 2.4);
  light.position.copy(VIEW).add(new Vector3(-0.4, 0, 0.6));
  scene.add(light, new AmbientLight(0xffffff, 1.7));

  const centre = box.getCenter(new Vector3());
  const span = box.getSize(new Vector3()).length() || 1;
  const camera = new OrthographicCamera();
  camera.up.set(0, 0, 1);
  camera.position
    .copy(VIEW)
    .multiplyScalar(span * 2)
    .add(centre);
  camera.lookAt(centre);
  camera.near = 0;
  camera.far = span * 4;
  camera.updateMatrixWorld(true);
  // The box's corners as the camera sees them, so the frame fits the parts
  // and not the sphere around them.
  const seen = new Box3();
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z])
        seen.expandByPoint(
          new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse),
        );
  const wide = (seen.max.x - seen.min.x) / 2 || 1;
  const high = (seen.max.y - seen.min.y) / 2 || 1;
  const middle = seen.getCenter(new Vector3());

  try {
    const entries: ZipEntry[] = [];
    for (const size of sizes) {
      renderer.setSize(size.width, size.height, false);
      const aspect = size.width / size.height;
      const half = Math.max(high, wide / aspect) / (1 - 2 * MARGIN);
      camera.left = middle.x - half * aspect;
      camera.right = middle.x + half * aspect;
      camera.top = middle.y + half;
      camera.bottom = middle.y - half;
      camera.updateProjectionMatrix();
      renderer.setClearColor(0x000000, 0);
      renderer.render(scene, camera);
      entries.push({
        name: pictureName(size.width, size.height),
        data: [await pngOf(canvas)],
      });
    }
    return entries;
  } finally {
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
};

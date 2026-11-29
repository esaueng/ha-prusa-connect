import {
  Group,
  Mesh,
  MeshBasicMaterial,
  type BufferGeometry,
  type Matrix4,
} from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

import { PLACED_HEADER } from './import-limits';

/** One placed mesh of the STL a plate is saved as. */
export interface PlacedMesh {
  readonly geometry: BufferGeometry;
  readonly matrix: Matrix4;
}

/**
 * A mesh with each triangle's last two corners swapped, so a matrix that
 * mirrors it leaves its faces looking out.
 */
const turnedOut = (geometry: BufferGeometry): BufferGeometry => {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const position = flat.getAttribute('position');
  for (let at = 0; at + 2 < position.count; at += 3) {
    const x = position.getX(at + 1);
    const y = position.getY(at + 1);
    const z = position.getZ(at + 1);
    position.setXYZ(
      at + 1,
      position.getX(at + 2),
      position.getY(at + 2),
      position.getZ(at + 2),
    );
    position.setXYZ(at + 2, x, y, z);
  }
  return flat;
};

/**
 * Writes meshes as one binary STL, each where its matrix places it. A matrix
 * that mirrors writes each triangle's corners the other way round, so the
 * faces still look out. With `placed` the header marks the file as written
 * here, so opening it again keeps its position on the plate.
 */
export const makeSTL = (meshes: readonly PlacedMesh[], placed = true): Blob => {
  const material = new MeshBasicMaterial();
  const group = new Group();
  const made: BufferGeometry[] = [];
  for (const { geometry: own, matrix } of meshes) {
    const geometry = matrix.determinant() < 0 ? turnedOut(own) : own;
    if (geometry !== own) made.push(geometry);
    const mesh = new Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(matrix);
    group.add(mesh);
  }
  group.updateMatrixWorld(true);
  const data = new STLExporter().parse(group, { binary: true });
  material.dispose();
  for (const geometry of made) geometry.dispose();
  const bytes = new Uint8Array(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).slice();
  if (placed) bytes.set(PLACED_HEADER);
  return new Blob([bytes], { type: 'application/octet-stream' });
};

// The bed, the camera and the light that the build plate and the Preview both
// draw in, on a canvas of their own. The stage sizes the view to the bed,
// turns it between the angled view and the view from the top, and draws a
// frame only when something changed.
import {
  AmbientLight,
  type Box3,
  BoxGeometry,
  BufferGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshPhongMaterial,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import type { STLBed } from '../api';
import { bedCentre } from './part';

// three.js takes colours as numbers. These are the bed's greys, as the 3D
// view has drawn them since the first Prepare panel.
const BED = 0x252c34;
const GRID = 0x53616e;

const BED_THICKNESS = 3;
const GRID_SPACING = 10;
// How much room the view leaves around the bed, as a share of its larger side.
const VIEW_PADDING = 1.05;

const gridFor = (width: number, depth: number): BufferGeometry => {
  const points: number[] = [];
  for (let x = 0; x <= width; x += GRID_SPACING)
    points.push(x - width / 2, -depth / 2, 0, x - width / 2, depth / 2, 0);
  for (let y = 0; y <= depth; y += GRID_SPACING)
    points.push(-width / 2, y - depth / 2, 0, width / 2, y - depth / 2, 0);
  return new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(points, 3),
  );
};

export interface Stage {
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: OrthographicCamera;
  readonly controls: OrbitControls;
  /** Asks for a frame; several asks before it is drawn draw one. */
  readonly draw: () => void;
  /** Draws the bed, and answers false when it is the bed already drawn. */
  readonly bed: (bed: STLBed) => boolean;
  readonly view: (top: boolean) => void;
  /** Turns the view to `top` and fills it with the box, centred on it. */
  readonly fit: (top: boolean, box: Box3) => void;
  readonly dispose: () => void;
}

/**
 * `afterRender` runs after each frame is drawn, for a layer drawn over the
 * canvas that follows the camera, such as the labels of the Preview.
 */
export const stageOn = (
  canvas: HTMLCanvasElement,
  afterRender?: () => void,
): Stage => {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new Scene();
  const camera = new OrthographicCamera();
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.maxPolarAngle = Math.PI / 2;
  controls.minZoom = 0.25;
  controls.maxZoom = 8;

  const light = new DirectionalLight(0xffffff, 2.4);
  light.position.set(-120, -180, 260);
  scene.add(light, new AmbientLight(0xffffff, 1.7));

  const bedMaterial = new MeshPhongMaterial({ color: BED });
  const gridMaterial = new LineBasicMaterial({ color: GRID });
  const bedGroup = new Group();
  let plate = new Mesh(new BoxGeometry(), bedMaterial);
  let grid = new LineSegments(new BufferGeometry(), gridMaterial);
  bedGroup.add(plate, grid);
  scene.add(bedGroup);

  let span = 250;
  let centre: [number, number] = [0, 0];
  let lastBed: STLBed | undefined;
  let frame: number | undefined;

  const draw = (): void => {
    if (frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      renderer.render(scene, camera);
      afterRender?.();
    });
  };

  const resize = (): void => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width === 0 || height === 0) return;
    const half = (span * VIEW_PADDING) / 2;
    const aspect = width / height;
    camera.left = -half * Math.max(aspect, 1);
    camera.right = -camera.left;
    camera.top = half * Math.max(1 / aspect, 1);
    camera.bottom = -camera.top;
    camera.far = span * 16;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    draw();
  };

  const view = (top: boolean): void => {
    const [x, y] = centre;
    controls.target.set(x, y, 0);
    camera.zoom = 1;
    if (top) camera.position.set(x, y - span / 10000, span * 3);
    else camera.position.set(x + span * 0.25, y - span * 1.1, span * 0.8);
    controls.update();
    resize();
  };

  const fit = (top: boolean, box: Box3): void => {
    view(top);
    if (box.isEmpty()) return;
    const size = box.max.clone().sub(box.min);
    const across = Math.max(Math.hypot(size.x, size.y), size.z, 1);
    // The view keeps a margin around the box, and never zooms out past the bed.
    camera.zoom = Math.min(
      controls.maxZoom,
      Math.max(1, span / (across * 1.6)),
    );
    const centre = box.getCenter(box.max.clone());
    const shift = centre.clone().sub(controls.target);
    controls.target.copy(centre);
    camera.position.add(shift);
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  };

  // The canvas has no size of its own; the layout gives it one, and only an
  // observer hears when that changes.
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.addEventListener('change', draw);
  // A view from under the bed, which painting allows, would look at the
  // bed's own underside, so the bed is left out while the eye is below it.
  const underBed = (): void => {
    bedGroup.visible = camera.position.z >= controls.target.z;
  };
  controls.addEventListener('change', underBed);

  return {
    renderer,
    scene,
    camera,
    controls,
    draw,
    bed: (bed) => {
      if (
        lastBed?.min_x === bed.min_x &&
        lastBed.min_y === bed.min_y &&
        lastBed.max_x === bed.max_x &&
        lastBed.max_y === bed.max_y &&
        lastBed.height === bed.height
      )
        return false;
      lastBed = bed;
      const width = bed.max_x - bed.min_x;
      const depth = bed.max_y - bed.min_y;
      // The angled view turns the bed, so its diagonal is what has to fit.
      span = Math.hypot(width, depth);
      centre = bedCentre(bed);
      bedGroup.position.set(...centre, 0);
      bedGroup.remove(plate, grid);
      plate.geometry.dispose();
      grid.geometry.dispose();
      plate = new Mesh(
        new BoxGeometry(width, depth, BED_THICKNESS),
        bedMaterial,
      );
      plate.position.z = -BED_THICKNESS / 2 - 0.08;
      grid = new LineSegments(gridFor(width, depth), gridMaterial);
      grid.position.z = -0.04;
      bedGroup.add(plate, grid);
      return true;
    },
    view,
    fit,
    dispose: () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener('change', underBed);
      controls.dispose();
      plate.geometry.dispose();
      grid.geometry.dispose();
      bedMaterial.dispose();
      gridMaterial.dispose();
      renderer.dispose();
    },
  };
};

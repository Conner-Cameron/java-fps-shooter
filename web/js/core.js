import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
// Renderer, scene, camera and lights -- created once at import time and shared by every other module.
// ================================================================
// Renderer / scene / camera
// ================================================================
export const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
// ACES gives highlights (the sun, muzzle flash, portal glow, bloom) a filmic roll-off instead of
// clipping to flat white, and is what the bloom pass below expects to sit in front of.
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb8d4dc);
scene.fog = new THREE.Fog(0xb8d4dc, 20, 95);

export const BASE_FOV = 70;
export const camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 1.7, 8);
scene.add(camera); // needed so the view-model gun (parented to the camera below) gets rendered

scene.add(new THREE.AmbientLight(0xffffff, 0.9));
// Sky-to-ground fill: the photo PBR surfaces (see pbr.js) rely on bounce light to read as lit, not as black.
scene.add(new THREE.HemisphereLight(0xdfe9f5, 0x5a5444, 1.3));
const sun = new THREE.DirectionalLight(0xffffff, 1.1);
sun.position.set(10, 20, 10);
// Every map's ground is centered on the origin (see map.json / web/maps/*.json), so the default
// shadow target (0,0,0) already covers it -- the frustum below just has to be wide enough to hold it.
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -35;
sun.shadow.camera.right = 35;
sun.shadow.camera.top = 35;
sun.shadow.camera.bottom = -35;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0015;
sun.shadow.normalBias = 0.02;
scene.add(sun);

// ================================================================
// Post-processing: render -> bloom (bright, emissive things like the muzzle flash, portal glow and
// bullet tracers get a soft glow) -> output (applies the tone mapping/color space above correctly
// when going through a composer, per three.js's own guidance). The composer's render target is
// multisampled so antialiasing survives going through post-processing, same as the renderer's own
// built-in antialias would without it.
// ================================================================
const renderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  samples: 4,
  type: THREE.HalfFloatType
});
export const composer = new EffectComposer(renderer, renderTarget);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.45, // strength -- only genuinely bright things (sky, flashes, glow, tracers) should bloom
  0.4,  // radius
  0.86  // threshold
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

/** Renders the scene through the post-processing stack; call this once per frame instead of renderer.render(). */
export function renderFrame() {
  composer.render();
}

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  bloomPass.resolution.set(window.innerWidth, window.innerHeight);
});

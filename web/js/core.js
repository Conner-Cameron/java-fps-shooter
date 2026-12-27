import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
// Renderer, scene, camera and lights -- created once at import time and shared by every other module.
// ================================================================
// Renderer / scene / camera
// ================================================================
// antialias:false -- the composer below renders into its own multisampled offscreen target, so the
// canvas's own default framebuffer never receives a raw (non-post-processed) draw; letting the
// context itself allocate an MSAA backbuffer for that would just be extra resolve work on every
// frame for a surface that only ever gets a flat textured quad blitted into it (EffectComposer's
// final OutputPass).
// Quality/diagnostic overrides via URL query params: ?perf shows a live fps/frame-time HUD (see
// game.js), ?bloom re-enables bloom (off by default -- see below), ?noshadow turns off shadows,
// ?dpr=N overrides the device-pixel-ratio cap. All default to the fast/shipped configuration.
const __diag = new URLSearchParams(location.search);

export const renderer = new THREE.WebGLRenderer({ antialias: false });
// Capped at 1.5x: above that, fragment-bound cost (shadow sampling, bloom, 2K PBR texture lookups)
// scales with pixel count (devicePixelRatio^2), so an uncapped 2x/3x DPR display was quietly
// rendering 4x-9x the pixels for a sharpness gain that's hard to see in a fast-moving FPS. 1.5
// keeps most of that sharpness on standard hi-DPI laptops while keeping the pixel count sane.
renderer.setPixelRatio(__diag.has("dpr") ? Number(__diag.get("dpr")) : Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
// ACES gives highlights (the sun, muzzle flash, portal glow, bloom) a filmic roll-off instead of
// clipping to flat white, and is what the bloom pass below expects to sit in front of.
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = !__diag.has("noshadow");
// PCF (not PCFSoft): still a filtered, non-blocky shadow edge, but PCFSoft's extra-wide sample
// kernel was one of the more expensive per-fragment costs in the stack -- see the mapSize cut below
// for the other half of that saving.
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb8d4dc);
scene.fog = new THREE.Fog(0xb8d4dc, 20, 95);

// ================================================================
// Environment map: a cheap procedural sky-gradient IBL probe (not a photo HDRI) so every
// MeshStandardMaterial in the scene -- walls, rocks, glass, the control-point pylons -- picks up a
// plausible reflection/ambient tint of the sky instead of relying on flat ambient + hemisphere
// light alone. Built once from a tiny canvas gradient (same colors as the sky dome in world.js,
// which reads SKY_TOP/SKY_BOTTOM below), not from rendering the real scene, so there's no
// per-frame or even per-map-load cost beyond this one-time PMREM compute at startup. Most surfaces
// here are rough (roughness ~1), so the visible effect is subtle, correct-feeling ambient color/
// darkening by orientation rather than a mirror-like shine; low-roughness materials (the glass
// panes, the faceted zone pylons) show a real soft reflection.
export const SKY_TOP = 0x4d76b3;
export const SKY_BOTTOM = 0xb8d4dc;

function buildSkyEnvironment() {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  const top = new THREE.Color(SKY_TOP);
  const bottom = new THREE.Color(SKY_BOTTOM);
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, "#" + top.getHexString());
  grad.addColorStop(0.45, "#" + bottom.getHexString());
  // Lower hemisphere (what a window or pylon mostly reflects back at head height) settles toward a
  // muted olive bounce-light tone instead of mirroring the bright sky underneath the player's own
  // feet -- matches the hemisphere light's ground color below.
  grad.addColorStop(1, "#4a4638");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(tex);
  tex.dispose();
  pmrem.dispose();
  return envRT.texture;
}
scene.environment = buildSkyEnvironment();

export const BASE_FOV = 70;
export const camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 1.7, 8);
scene.add(camera); // needed so the view-model gun (parented to the camera below) gets rendered

scene.add(new THREE.AmbientLight(0xffffff, 0.9));
// Sky-to-ground fill: the photo PBR surfaces (see pbr.js) rely on bounce light to read as lit, not as black.
scene.add(new THREE.HemisphereLight(0xdfe9f5, 0x5a5444, 1.3));
export const sun = new THREE.DirectionalLight(0xffffff, 1.1);
sun.position.set(10, 20, 10);
// Every map's ground is centered on the origin (see map.json / web/maps/*.json), so the default
// shadow target (0,0,0) already covers it -- the frustum below just has to be wide enough to hold it.
sun.castShadow = true;
// 1024 (not 2048): a 4x reduction in shadow-depth-pass raster + sampling cost. At this arena's scale
// (shadow camera covers a 70x70 area, see below) 1024 still reads as crisp; 2048 was spending a lot
// of fill-rate on precision nothing in a fast-paced shooter needs to notice. ?shadowmap=N overrides
// this for A/B comparison (see the real-hardware shadow-cost findings in the perf report).
const shadowMapSize = __diag.has("shadowmap") ? Number(__diag.get("shadowmap")) : 1024;
sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
const shadowExtent = __diag.has("shadowext") ? Number(__diag.get("shadowext")) : 35;
sun.shadow.camera.left = -shadowExtent;
sun.shadow.camera.right = shadowExtent;
sun.shadow.camera.top = shadowExtent;
sun.shadow.camera.bottom = -shadowExtent;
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
// samples: 2 (not 4) -- halves the MSAA resolve cost on this target for an edge-smoothing
// difference that's hard to notice once bloom is already softening those same edges.
const renderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  samples: 2,
  type: THREE.HalfFloatType
});
export const composer = new EffectComposer(renderer, renderTarget);
composer.addPass(new RenderPass(scene, camera));
// UnrealBloomPass builds its own internal mip chain regardless, but the *first* downsample is at
// whatever resolution it's constructed with -- passing the full window size meant that first pass
// (and its blur) ran at full (DPR-scaled) resolution for a soft, blurry effect that doesn't need it.
// Halving it noticeably cuts bloom's cost with no visible loss (it's already a blur).
const bloomRes = new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2);
const bloomPass = new UnrealBloomPass(
  bloomRes,
  0.45, // strength -- only genuinely bright things (sky, flashes, glow, tracers) should bloom
  0.4,  // radius
  0.86  // threshold
);
// Off by default: on real (non-SwiftShader) hardware this was measured as the single biggest
// fragment-bound cost in the whole stack -- a real device/browser A/B (?perf HUD, bloom on vs off)
// showed roughly a 40% frame-time cut from disabling it alone, far more than shadows or the
// pixel-ratio cap cost. ?bloom re-enables it for comparison.
bloomPass.enabled = __diag.has("bloom");
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

/** Renders the scene through the post-processing stack; call this once per frame instead of renderer.render(). */
export function renderFrame() {
  composer.render();
}

window.addEventListener("resize", () => {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  bloomPass.resolution.set(window.innerWidth / 2, window.innerHeight / 2);
});

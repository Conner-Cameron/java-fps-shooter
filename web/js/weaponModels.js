import * as THREE from "three";
import { camera, renderer } from "./core.js";
import { loadWeaponAssets, makeEnvironment, instantiateWeapon } from "./assets.js";
import { WEAPONS } from "./weapons.js";
import { makeCanvasTexture, tiledClone, metalTexture, metalNormal, metalArm, smgSkinTexture, smgSkinNormal, smgSkinArm, arSkinTexture, arSkinNormal, arSkinArm } from "./textures.js";
import { copyUv1 } from "./pbr.js";

// The rifle is equipped until the loadout screen says otherwise (matches
// the initial currentWeapon in game.js).
const DEFAULT_GUN = 1;

function createGunModel(type, customMats) {
  const group = new THREE.Group();
  // Knife (the only weapon with no customMats): plain brushed-gunmetal PBR, same metal skin as the
  // player/enemy armor (see playerModel.js) -- one texture, many tints, same as everything else here.
  const metalMat = (customMats && customMats.metalMat) || new THREE.MeshStandardMaterial({
    color: 0x6b6f78, map: tiledClone(metalTexture, 1, 1), normalMap: tiledClone(metalNormal, 1, 1),
    roughnessMap: tiledClone(metalArm, 1, 1), aoMap: aoChannel(metalArm), roughness: 1, metalness: 0
  });
  const accentMat = (customMats && customMats.accentMat) || new THREE.MeshStandardMaterial({
    color: 0x17181a, map: tiledClone(metalTexture, 1, 1), normalMap: tiledClone(metalNormal, 1, 1),
    roughnessMap: tiledClone(metalArm, 1, 1), aoMap: aoChannel(metalArm), roughness: 1, metalness: 0
  });
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xfff2b0 });

  function part(mat, x, y, z, sx, sy, sz) {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    copyUv1(geo); // needed by the rifle/SMG's aoMap (see rifleMats/smgMats below); harmless for the rest
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  }
  // Same as part(), tilted about the X axis (radians) -- for angled grips and magazines.
  function partR(mat, x, y, z, sx, sy, sz, rx) {
    const mesh = part(mat, x, y, z, sx, sy, sz);
    mesh.rotation.x = rx;
    return mesh;
  }

  let flashPos;
  if (type === 0) {
    // Pistol -- compact, no stock
    part(metalMat, 0, -0.02, 0.05, 0.1, 0.1, 0.3);
    part(metalMat, 0, 0.01, -0.18, 0.04, 0.04, 0.18);
    part(accentMat, 0, -0.16, 0.14, 0.08, 0.2, 0.09);
    part(accentMat, 0, -0.24, 0.1, 0.06, 0.12, 0.08);
    flashPos = [0, 0.01, -0.3];
  } else if (type === 2) {
    // Sniper -- long barrel, scope, extended stock
    part(metalMat, 0, -0.02, 0.15, 0.1, 0.1, 0.6);
    part(metalMat, 0, 0.01, -0.5, 0.04, 0.04, 0.55);
    part(accentMat, 0, 0.09, 0.05, 0.06, 0.06, 0.3);
    part(accentMat, 0, -0.16, 0.28, 0.08, 0.18, 0.1);
    part(metalMat, 0, 0.02, 0.55, 0.08, 0.09, 0.3);
    flashPos = [0, 0.01, -0.8];
  } else if (type === 3) {
    // SMG (MP5-style): boxy receiver, deep handguard, short barrel shroud, a long straight
    // magazine ahead of the grip, and a thin folding stock. Shorter overall than the rifle.
    part(metalMat, 0, 0.0, 0.02, 0.09, 0.12, 0.36);
    part(accentMat, 0, -0.01, -0.22, 0.1, 0.09, 0.2);
    part(metalMat, 0, 0.01, -0.4, 0.035, 0.035, 0.2);
    part(metalMat, 0, 0.01, -0.36, 0.06, 0.06, 0.12);
    part(metalMat, 0, 0.09, 0.1, 0.02, 0.03, 0.04);
    partR(accentMat, 0, -0.15, 0.2, 0.07, 0.16, 0.07, -0.2);
    partR(accentMat, 0, -0.22, -0.04, 0.06, 0.22, 0.08, 0.06);
    part(metalMat, 0, 0.04, 0.36, 0.05, 0.04, 0.2);
    part(accentMat, 0, 0.0, 0.36, 0.05, 0.1, 0.03);
    flashPos = [0, 0.01, -0.55];
  } else if (type === 4) {
    // Knife -- flat blade, small crossguard, grip handle. No muzzle flash
    // (the flash mesh below still exists but is simply never triggered).
    part(metalMat, 0, 0, -0.15, 0.02, 0.03, 0.32);
    part(accentMat, 0, 0, 0.03, 0.07, 0.025, 0.02);
    part(accentMat, 0, -0.01, 0.13, 0.035, 0.035, 0.17);
    flashPos = [0, 0, 0.3];
  } else {
    // Rifle (AR-style, default): lower and upper receiver, a red-dot optic on a top rail, quad handguard with
    // a gas tube, barrel with flash hider, angled pistol grip and magazine, and a buttstock with buffer tube.
    // Kept in step with the desktop table in GunModels.PARTS.
    part(accentMat, 0, -0.04, -0.08, 0.075, 0.12, 0.42);
    part(metalMat, 0, 0.05, -0.2, 0.075, 0.08, 0.5);
    part(accentMat, 0, 0.105, -0.22, 0.05, 0.02, 0.22);
    // Red-dot housing: open down the middle so the sight line runs through it (the dot itself is on the HUD).
    part(metalMat, -0.035, 0.16, -0.25, 0.012, 0.08, 0.12);
    part(metalMat, 0.035, 0.16, -0.25, 0.012, 0.08, 0.12);
    part(metalMat, 0, 0.2, -0.25, 0.058, 0.012, 0.12);
    part(accentMat, 0, -0.01, -0.62, 0.095, 0.095, 0.4);
    part(metalMat, 0, 0.058, -0.62, 0.02, 0.02, 0.4);
    part(metalMat, 0, -0.01, -0.985, 0.03, 0.03, 0.33);
    part(accentMat, 0, 0.07, -0.8, 0.01, 0.05, 0.01);
    part(accentMat, 0, -0.01, -1.17, 0.045, 0.045, 0.06);
    partR(accentMat, 0, -0.15, 0.02, 0.06, 0.17, 0.07, -0.25);
    partR(accentMat, 0, -0.22, -0.22, 0.065, 0.22, 0.1, 0.12);
    part(accentMat, 0, -0.02, 0.24, 0.06, 0.13, 0.22);
    part(metalMat, 0, 0.0, 0.36, 0.04, 0.05, 0.36);
    part(accentMat, 0, -0.02, 0.54, 0.065, 0.13, 0.03);
    flashPos = [0, -0.01, -1.2];
  }

  const flash = part(flashMat, flashPos[0], flashPos[1], flashPos[2], 0.16, 0.16, 0.16);
  flash.visible = false;
  group.userData.flash = flash;
  return group;
}

const GUN_BASE_POS = { x: 0.32, y: -0.32, z: -0.6 };
const ADS_GUN_POS = { x: 0, y: -0.16, z: -0.45 }; // raised toward center when aiming (x = 0 centers the sight on the aim line)
const GUN_RECOIL_DURATION = 0.18;
const GUN_MUZZLE_FLASH_DURATION = 0.05;
const RELOAD_ANIM_DURATION = 0.5; // the dip-and-return plays over this window; a longer reload just holds at rest after

// Weapon photo textures: loaded from real reference photos (web/assets/
// *_reference.png) instead of the procedural metal used by the other
// weapons. TextureLoader is async, but the gun models below are built
// synchronously, so each canvas starts out flat-filled with a fallback
// tint and gets repainted in place (two cropped regions -- one for the
// metal parts, one for the accent parts) once its image arrives.
function makeWeaponPhotoMats(imagePath, metalCrop, accentCrop) {
  const metalTex = makeCanvasTexture(256, (ctx, size) => {
    ctx.fillStyle = "#6b6f78";
    ctx.fillRect(0, 0, size, size);
  });
  const accentTex = makeCanvasTexture(256, (ctx, size) => {
    ctx.fillStyle = "#17181a";
    ctx.fillRect(0, 0, size, size);
  });
  new THREE.TextureLoader().load(imagePath, (loaded) => {
    const src = loaded.image;
    metalTex.image.getContext("2d").drawImage(src, ...metalCrop, 0, 0, 256, 256);
    metalTex.needsUpdate = true;
    accentTex.image.getContext("2d").drawImage(src, ...accentCrop, 0, 0, 256, 256);
    accentTex.needsUpdate = true;
  });
  return {
    metalMat: new THREE.MeshLambertMaterial({ color: 0xffffff, map: metalTex }),
    accentMat: new THREE.MeshLambertMaterial({ color: 0xffffff, map: accentTex })
  };
}

const pistolMats = makeWeaponPhotoMats("assets/pistol_reference.png", [550, 90, 300, 300], [740, 350, 180, 180]);
const sniperMats = makeWeaponPhotoMats("assets/sniper_reference.png", [640, 75, 220, 220], [100, 400, 220, 220]);
// Rifle and SMG are code-built models with plain materials (no photo sheet for them):
// the rifle is black polymer with gunmetal parts, the SMG a darker gunmetal with a black
// furniture set, so each reads differently from the photo-skinned sniper and pistol.
// Both now get the same PBR treatment as the terrain sets (see pbr.js pbrMaterial()): a color
// map, a normal map and an ARM map (R = AO, G = roughness, B = metalness = 0) derived from the
// same panel artwork (see textures.js). aoMap needs uv1, which part()/partR() above now set.
function aoChannel(tex) {
  const c = tex.clone();
  c.needsUpdate = true;
  c.channel = 1; // sample uv1, not uv -- see pbr.js's own aoMap handling
  return c;
}
// AR: the concept-art skin (blue-black faceted plates, red accents); accent parts take it darkened.
const rifleMats = {
  metalMat: new THREE.MeshStandardMaterial({ color: 0xffffff, map: arSkinTexture, normalMap: arSkinNormal, roughnessMap: arSkinArm, aoMap: aoChannel(arSkinArm), roughness: 1, metalness: 0 }),
  accentMat: new THREE.MeshStandardMaterial({ color: 0x8c8c8c, map: arSkinTexture, normalMap: arSkinNormal, roughnessMap: arSkinArm, aoMap: aoChannel(arSkinArm), roughness: 1, metalness: 0 })
};
// SMG: the concept-art skin (charcoal panels, amber strips); the accent parts take the same skin darkened.
const smgMats = {
  metalMat: new THREE.MeshStandardMaterial({ color: 0xffffff, map: smgSkinTexture, normalMap: smgSkinNormal, roughnessMap: smgSkinArm, aoMap: aoChannel(smgSkinArm), roughness: 1, metalness: 0 }),
  accentMat: new THREE.MeshStandardMaterial({ color: 0x8c8c8c, map: smgSkinTexture, normalMap: smgSkinNormal, roughnessMap: smgSkinArm, aoMap: aoChannel(smgSkinArm), roughness: 1, metalness: 0 })
};

// Knife has no reference photo -- createGunModel() falls back to its
// original plain procedural metal/accent materials when no customMats
// are given, same as every weapon looked before the photo textures.
// Real glTF models (web/assets/manifest.json) replace the procedural boxes
// per weapon where available; anything missing keeps the procedural model.
const weaponAssets = await loadWeaponAssets();
const mainEnv = weaponAssets.size ? makeEnvironment(renderer) : null;

function buildWeapon(type, mats, env) {
  return weaponAssets.has(type) ? instantiateWeapon(weaponAssets.get(type), env) : createGunModel(type, mats);
}

const gunModels = [
  buildWeapon(0, pistolMats, mainEnv), buildWeapon(1, rifleMats, mainEnv), buildWeapon(2, sniperMats, mainEnv),
  buildWeapon(3, smgMats, mainEnv), buildWeapon(4, undefined, mainEnv)
];
gunModels.forEach((g, i) => {
  g.position.set(GUN_BASE_POS.x, GUN_BASE_POS.y, GUN_BASE_POS.z);
  g.rotation.y = THREE.MathUtils.degToRad(8);
  g.visible = i === DEFAULT_GUN;
  camera.add(g);
});

// ================================================================
// Loadout-screen weapon icons: a separate offscreen renderer (its own
// canvas is never attached to the page) shared by all four preview
// cards. Each icon gets its own gun-model instance built from the same
// materials as the real equipped guns above (createGunModel() just
// makes new meshes; the materials/textures -- including the loaded
// photo crops -- are shared objects), so a preview always matches what
// you'll actually be holding, texture pop-in included. Rendered once
// per frame, only while the loadout screen is actually visible, via
// renderWeaponIcons() below (called from the main tick() loop).
// ================================================================
const iconPreviewCanvas = document.createElement("canvas");
iconPreviewCanvas.width = 160;
iconPreviewCanvas.height = 120;
const iconPreviewRenderer = new THREE.WebGLRenderer({ canvas: iconPreviewCanvas, alpha: true, antialias: true });
iconPreviewRenderer.setSize(160, 120, false);

const iconPreviewScene = new THREE.Scene();
iconPreviewScene.add(new THREE.AmbientLight(0xffffff, 0.7));
const iconPreviewLight = new THREE.DirectionalLight(0xffffff, 0.9);
iconPreviewLight.position.set(2, 3, 2);
iconPreviewScene.add(iconPreviewLight);

const iconPreviewCamera = new THREE.PerspectiveCamera(32, 160 / 120, 0.05, 10);
iconPreviewCamera.position.set(0.55, 0.22, 0.75);
iconPreviewCamera.lookAt(0, -0.02, 0);

// Its own environment: a WebGL texture can't be shared with the main renderer.
const iconEnv = weaponAssets.size ? makeEnvironment(iconPreviewRenderer) : null;
// Procedural boxes keep the original full turntable spin. A real model is
// re-centered inside a wrapper (so it turns around its own middle, not the
// file's origin) and only sways around the manifest's `iconRotationY` -- a
// thin cut-out or any model with a "good side" looks wrong edge-on.
function buildIconModel(type, mats) {
  if (!weaponAssets.has(type)) {
    // Procedural models are built at their own size and origin, so center and scale them into
    // the icon frame the same way the glTF path below does.
    const inner = createGunModel(type, mats);
    inner.userData.flash.visible = false;
    const box = new THREE.Box3().setFromObject(inner);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    inner.position.set(-center.x, -center.y, -center.z);
    const wrapper = new THREE.Group();
    wrapper.add(inner);
    wrapper.scale.setScalar(0.62 / Math.max(size.x, size.y, size.z));
    wrapper.userData.baseYaw = THREE.MathUtils.degToRad(20);
    wrapper.userData.spin = true;
    return wrapper;
  }
  const inner = buildWeapon(type, mats, iconEnv);
  inner.userData.flash.visible = false;
  const box = new THREE.Box3().setFromObject(inner);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  inner.position.set(-center.x, -0.02 - center.y, -center.z);
  const wrapper = new THREE.Group();
  wrapper.add(inner);
  wrapper.scale.setScalar(0.62 / Math.max(size.x, size.y, size.z)); // fit the icon frame whatever the model's size
  wrapper.userData.baseYaw = weaponAssets.get(type).spec.iconRotationY ?? THREE.MathUtils.degToRad(20);
  wrapper.userData.spin = false;
  return wrapper;
}

const iconGunModels = [
  buildIconModel(0, pistolMats),
  buildIconModel(1, rifleMats),
  buildIconModel(2, sniperMats),
  buildIconModel(3, smgMats)
];
iconGunModels.forEach((g) => { g.rotation.y = g.userData.baseYaw; });

const iconCanvases = [0, 1, 2, 3].map((i) => document.querySelector(`[data-weapon-icon="${i}"]`));
const iconCtx = iconCanvases.map((c) => c.getContext("2d"));
let iconTime = 0;

export function renderWeaponIcons(dt, visible) {
  if (!visible) return;
  iconTime += dt;
  for (let i = 0; i < 4; i++) {
    const g = iconGunModels[i];
    if (g.userData.spin) g.rotation.y += dt * 0.4;
    else g.rotation.y = g.userData.baseYaw + Math.sin(iconTime * 0.9) * 0.5;
    iconPreviewScene.add(g);
    iconPreviewRenderer.render(iconPreviewScene, iconPreviewCamera);
    iconPreviewScene.remove(g);
    iconCtx[i].clearRect(0, 0, 160, 120);
    iconCtx[i].drawImage(iconPreviewCanvas, 0, 0);
  }
}

let gunIdleTime = 0;
let gunWalkTime = 0;
let gunMovingFactor = 0;
let gunRecoilTimer = 0;
let gunKickYaw = 0; // small per-shot random horizontal kick, decays together with the recoil itself
let gunReloadAnimT = 0;
let gunWasReloading = false;

export function triggerGunFire() {
  gunRecoilTimer = GUN_RECOIL_DURATION;
  gunKickYaw = (Math.random() * 2 - 1) * THREE.MathUtils.degToRad(1.2);
}

/** The current weapon's muzzle, in world space -- the flash mesh already sits there (see flashPos above). */
export function muzzleWorldPosition(weaponIdx) {
  return gunModels[weaponIdx].userData.flash.getWorldPosition(new THREE.Vector3());
}

let gunSprintFactor = 0;

export function updateGunModel(weaponIdx, dt, moving, adsBlendAmount, sprinting, reloading = false, climbing = false) {
  gunIdleTime += dt;
  gunMovingFactor += ((moving ? 1 : 0) - gunMovingFactor) * Math.min(1, dt * 8);
  gunSprintFactor += ((sprinting && moving ? 1 : 0) - gunSprintFactor) * Math.min(1, dt * 8);
  // Sprinting quickens the cadence on top of the normal walk pace.
  if (moving) gunWalkTime += dt * (9 + gunSprintFactor * 5);
  if (gunRecoilTimer > 0) gunRecoilTimer = Math.max(0, gunRecoilTimer - dt);

  // The dip plays once at the start of a reload and holds at rest afterward, regardless of how
  // long the reload itself actually takes (a 2.2s sniper reload shouldn't mean 2.2s of motion).
  if (reloading && !gunWasReloading) gunReloadAnimT = 0;
  gunWasReloading = reloading;
  if (reloading) gunReloadAnimT += dt;
  const reloadPhase = reloading ? Math.min(1, gunReloadAnimT / RELOAD_ANIM_DURATION) : 0;
  const reloadDip = Math.sin(reloadPhase * Math.PI); // 0 -> 1 -> 0 across the window

  // Idle sway and walk bob fade out while aiming -- steadying your aim
  // is the whole point of ADS.
  const steadiness = 1 - adsBlendAmount;
  const idleSwayX = Math.sin(gunIdleTime * 0.6) * 0.012 * steadiness;
  const idleSwayY = Math.sin(gunIdleTime * 1.1) * 0.008 * steadiness;
  // Bob amplitude scales up while sprinting (side-to-side and up-down),
  // on top of the normal walk bob -- reads as an exaggerated, natural
  // running motion rather than a separate effect.
  const bobAmpX = 0.02 + gunSprintFactor * 0.028;
  const bobAmpY = 0.018 + gunSprintFactor * 0.022;
  const walkBobX = Math.sin(gunWalkTime) * bobAmpX * gunMovingFactor * steadiness;
  const walkBobY = Math.abs(Math.sin(gunWalkTime)) * bobAmpY * gunMovingFactor * steadiness;
  const sprintTiltZ = Math.sin(gunWalkTime) * THREE.MathUtils.degToRad(3) * gunSprintFactor * gunMovingFactor * steadiness;
  const recoilT = gunRecoilTimer / GUN_RECOIL_DURATION;
  // Smoothstep instead of the raw linear timer: the kick still snaps out instantly (recoilT jumps to
  // 1 the instant you fire), but the return now eases in and out instead of sliding back at a flat
  // rate -- reads as the gun settling, not a wind-up toy running down.
  const kick = recoilT * recoilT * (3 - 2 * recoilT);

  const basePos = {
    x: GUN_BASE_POS.x + (ADS_GUN_POS.x - GUN_BASE_POS.x) * adsBlendAmount,
    y: GUN_BASE_POS.y + (ADS_GUN_POS.y - GUN_BASE_POS.y) * adsBlendAmount,
    z: GUN_BASE_POS.z + (ADS_GUN_POS.z - GUN_BASE_POS.z) * adsBlendAmount
  };

  const activeGun = gunModels[weaponIdx];
  activeGun.position.set(
    basePos.x + idleSwayX + walkBobX,
    basePos.y + idleSwayY + walkBobY - reloadDip * 0.16,
    basePos.z + kick * 0.12
  );
  activeGun.rotation.y = THREE.MathUtils.degToRad(8) * steadiness + gunKickYaw * kick;
  activeGun.rotation.x = -THREE.MathUtils.degToRad(kick * 10) + THREE.MathUtils.degToRad(reloadDip * 14);
  activeGun.rotation.z = sprintTiltZ;
  activeGun.userData.flash.visible = gunRecoilTimer > GUN_RECOIL_DURATION - GUN_MUZZLE_FLASH_DURATION;

  // A real scope shows the view through the tube, not the gun's body -- hide the model once
  // mostly zoomed into the sniper's scope, or while both hands are busy climbing.
  activeGun.visible = !climbing && !(WEAPONS[weaponIdx].scope && adsBlendAmount > 0.5);
}

// Shows only the given weapon's first-person model.
export function showGun(idx) {
  gunModels.forEach((g, i) => { g.visible = i === idx; });
}

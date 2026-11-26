import * as THREE from "three";
import { tiledClone, metalTexture, metalNormal, metalArm } from "./textures.js";
import { copyUv1 } from "./pbr.js";

// ================================================================
// Blocky humanoid model, shared by all remote players. Arms and legs are
// pivot groups (at the shoulder/hip) so a walk cycle can swing them --
// amplitude driven by the avatar's own estimated speed, phase by distance
// covered -- see animateRemotePlayer() below, called from game.js's tick().
// ================================================================
// Same PBR metal skin as the knife (see weaponModels.js createGunModel()); armor/trim are just
// different tints of the one texture, color+normal+ARM, mirrored in Java by EnemyModel/WorldTextures.
function armorAoMap() {
  const c = metalArm.clone();
  c.needsUpdate = true;
  c.channel = 1; // sample uv1, not uv -- see pbr.js's aoMap handling
  return c;
}

/** A brightened tint of `hex` (toward white by `amount`) -- used for the chest badge below so
 * Domination's team colors get a third, higher-contrast tone without adding a new parameter. */
function brighten(hex, amount = 0.55) {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  const lerp = (c) => Math.round(c + (255 - c) * amount);
  return (lerp(r) << 16) | (lerp(g) << 8) | lerp(b);
}

/**
 * `armorColor`/`trimColor` default to the original neutral FFA tint; PvP callers in a team mode pass
 * the local or remote player's actual team color instead (see game.js's TEAM_COLORS). Each call still
 * gets its own fresh material instances (as before), so this is just parameterizing the existing
 * per-player materials, not introducing any new sharing/aliasing.
 */
export function createPlayerModel(armorColor = 0x8fa0b3, trimColor = 0x1e1f22) {
  const group = new THREE.Group();
  const armorMat = new THREE.MeshStandardMaterial({
    color: armorColor, map: tiledClone(metalTexture, 1, 1), normalMap: tiledClone(metalNormal, 1, 1),
    roughnessMap: tiledClone(metalArm, 1, 1), aoMap: armorAoMap(), roughness: 1, metalness: 0
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: trimColor, map: tiledClone(metalTexture, 1, 1), normalMap: tiledClone(metalNormal, 1, 1),
    roughnessMap: tiledClone(metalArm, 1, 1), aoMap: armorAoMap(), roughness: 1, metalness: 0
  });
  // Chest badge: a brightened tint of armorColor (see brighten()) -- a third, higher-contrast tone
  // so Domination's team colors read at a glance and at range, on top of the base armor/trim tint.
  const badgeMat = new THREE.MeshStandardMaterial({
    color: brighten(armorColor), map: tiledClone(metalTexture, 1, 1), normalMap: tiledClone(metalNormal, 1, 1),
    roughnessMap: tiledClone(metalArm, 1, 1), aoMap: armorAoMap(), roughness: 0.8, metalness: 0.1
  });
  // Kept flat and solidly red -- same "shoot here" readability as the desktop's EnemyModel head.
  const headMat = new THREE.MeshLambertMaterial({ color: 0xe82626 });

  function part(mat, x, y, z, sx, sy, sz, parent) {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    copyUv1(geo); // needed by armorMat/trimMat's aoMap; harmless for the plain headMat
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    (parent || group).add(mesh);
    return mesh;
  }

  part(armorMat, 0, 0.22, 0, 0.6, 0.65, 0.34);
  part(trimMat, 0, -0.1, 0, 0.62, 0.1, 0.36);
  part(trimMat, -0.4, 0.52, 0, 0.2, 0.16, 0.38);
  part(trimMat, 0.4, 0.52, 0, 0.2, 0.16, 0.38);
  part(badgeMat, 0, 0.3, 0.175, 0.18, 0.1, 0.04);

  // Legs + boots, pivoting at the hip (where the leg used to be a static box) so they can swing.
  const HIP_Y = -0.15;
  function leg(x) {
    const pivot = new THREE.Group();
    pivot.position.set(x, HIP_Y, 0);
    group.add(pivot);
    part(armorMat, 0, -0.3, 0, 0.26, 0.6, 0.26, pivot);
    part(trimMat, 0, -0.67, 0.02, 0.3, 0.18, 0.34, pivot);
    return pivot;
  }
  const leftLeg = leg(-0.15);
  const rightLeg = leg(0.15);

  function arm(x) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.46, 0);
    group.add(pivot);
    part(armorMat, 0, -0.25, 0, 0.18, 0.46, 0.18, pivot);
    part(trimMat, 0, -0.52, 0, 0.16, 0.14, 0.16, pivot);
    return pivot;
  }
  const leftArm = arm(-0.42);
  const rightArm = arm(0.42);

  part(headMat, 0, 0.72, 0, 0.36, 0.34, 0.36);

  return { group, leftArm, rightArm, leftLeg, rightLeg };
}

// group.position represents the model's "center" (~0.9 below eye height)
export const EYE_OFFSET = 0.9;

// Swing amplitude (radians) ramps up to these maxima as speed approaches REFERENCE_SPEED (roughly
// a full sprint) -- at a dead stop it's zero, so idle vs. moving is just this fading out/in
// smoothly rather than a hard switch between two poses.
const MAX_ARM_SWING = 0.95;
const MAX_LEG_SWING = 0.75;
const REFERENCE_SPEED = 9.5;
// A gentle forward lean while moving (more at speed) and a bank into turns (from the avatar's own
// yaw turn rate) -- small, stylized amounts that read as motion without looking broken on a blocky
// model.
const MAX_FORWARD_LEAN = 0.10;
const MAX_TURN_BANK = 0.16;
const TURN_RATE_FOR_MAX_BANK = 3.2; // rad/s yaw rate that maxes out the bank
// How many radians of walk-cycle phase one meter of covered ground advances -- tuned so a normal
// walk reads as a walk and a full sprint reads as a run, not a frantic blur or a slide.
const STRIDE_RATE = 2.3;
// Smoothing time constant (seconds) for the speed/turn-rate estimates: short enough to feel
// responsive, long enough that one noisy network update doesn't make the limbs twitch.
const ANIM_SMOOTHING = 0.12;

/**
 * Advances `rp`'s walk-cycle animation state from how far its (already-eased) position/yaw moved
 * this frame, and poses its limbs/lean accordingly. Call once per frame per remote player, after
 * easing `rp.group.position`/`rotation.y` toward their targets.
 */
export function animateRemotePlayer(rp, dt) {
  if (dt > 1e-4) {
    const dx = rp.group.position.x - rp.lastPos.x, dz = rp.group.position.z - rp.lastPos.z;
    const instSpeed = Math.hypot(dx, dz) / dt;
    let yawDiff = rp.group.rotation.y - rp.lastYaw;
    yawDiff = ((yawDiff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const instTurnRate = yawDiff / dt;
    const st = 1 - Math.exp(-dt / ANIM_SMOOTHING);
    rp.animSpeed += (instSpeed - rp.animSpeed) * st;
    rp.turnRate += (instTurnRate - rp.turnRate) * st;
  }
  rp.lastPos.set(rp.group.position.x, rp.group.position.y, rp.group.position.z);
  rp.lastYaw = rp.group.rotation.y;
  rp.walkPhase += rp.animSpeed * dt * STRIDE_RATE;

  const speedT = Math.max(0, Math.min(1, rp.animSpeed / REFERENCE_SPEED));
  const phase = Math.sin(rp.walkPhase);
  const armSwing = phase * MAX_ARM_SWING * speedT;
  const legSwing = phase * MAX_LEG_SWING * speedT;
  rp.leftArm.rotation.x = armSwing;
  rp.rightArm.rotation.x = -armSwing;
  rp.leftLeg.rotation.x = -legSwing;
  rp.rightLeg.rotation.x = legSwing;

  rp.group.rotation.x = MAX_FORWARD_LEAN * speedT;
  rp.group.rotation.z = Math.max(-MAX_TURN_BANK, Math.min(MAX_TURN_BANK, rp.turnRate / TURN_RATE_FOR_MAX_BANK * MAX_TURN_BANK));
}

export function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}


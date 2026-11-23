import * as THREE from "three";
import { scene } from "./core.js";
import { makeCanvasTexture } from "./textures.js";

// ================================================================
// Short-lived, non-gameplay visual flourishes: bullet tracers, impact sparks, muzzle smoke.
// None of this affects hit detection (that already happened by the time these spawn) -- it's purely
// what the shot *looks* like. One shared soft-dot sprite texture, cheap per-particle objects (arena
// shooter particle counts are tiny), added straight to the scene and pruned here each frame.
// ================================================================

// A soft radial dot, tinted per-particle via material.color -- reused for every spark/smoke puff.
const dotTexture = makeCanvasTexture(64, (ctx, size) => {
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.4, "rgba(255,255,255,0.7)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
});

const TRACER_LIFE = 0.05;
const SPARK_COUNT = 7;
const SPARK_LIFE = 0.25;
const SMOKE_LIFE = 0.45;

const tracers = [];
const particles = [];

/** A quick flash of light along the bullet's path -- a thin additive box stretched from start to end. */
export function spawnTracer(start, end) {
  const length = start.distanceTo(end);
  if (length < 0.05) return;
  const geo = new THREE.BoxGeometry(0.022, 0.022, length);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xfff2b0,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(start).lerp(end, 0.5);
  mesh.lookAt(end);
  scene.add(mesh);
  tracers.push({ mesh, age: 0 });
}

/** A small burst of sparks at a bullet's impact point, biased back along the shot's own direction. */
export function spawnImpactSparks(position, shotDir) {
  for (let i = 0; i < SPARK_COUNT; i++) {
    const mat = new THREE.SpriteMaterial({
      map: dotTexture,
      color: 0xffcf80,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.setScalar(0.08 + Math.random() * 0.06);
    sprite.position.copy(position);
    scene.add(sprite);
    const vel = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6 + 0.1, Math.random() - 0.5)
      .addScaledVector(shotDir, -0.6)
      .normalize()
      .multiplyScalar(1.5 + Math.random() * 2);
    particles.push({ sprite, vel, age: 0, life: SPARK_LIFE, gravity: 6, kind: "spark" });
  }
}

/** A soft puff of smoke at the muzzle after firing. */
export function spawnMuzzleSmoke(position) {
  const mat = new THREE.SpriteMaterial({
    map: dotTexture,
    color: 0x888888,
    transparent: true,
    opacity: 0.35,
    depthWrite: false
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.setScalar(0.12);
  sprite.position.copy(position);
  scene.add(sprite);
  particles.push({ sprite, vel: new THREE.Vector3(0, 0.35, 0), age: 0, life: SMOKE_LIFE, gravity: 0, kind: "smoke" });
}

/** Ages and prunes every tracer/particle; call once per frame. */
export function updateVfx(dt) {
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.age += dt;
    const k = Math.max(0, 1 - t.age / TRACER_LIFE);
    t.mesh.material.opacity = 0.9 * k;
    if (t.age >= TRACER_LIFE) {
      scene.remove(t.mesh);
      t.mesh.geometry.dispose();
      t.mesh.material.dispose();
      tracers.splice(i, 1);
    }
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.age += dt;
    p.vel.y -= p.gravity * dt;
    p.sprite.position.addScaledVector(p.vel, dt);
    const k = Math.max(0, 1 - p.age / p.life);
    p.sprite.material.opacity = (p.kind === "smoke" ? 0.35 : 1) * k;
    if (p.kind === "smoke") p.sprite.scale.setScalar(0.12 + (1 - k) * 0.35);
    if (p.age >= p.life) {
      scene.remove(p.sprite);
      p.sprite.material.dispose();
      particles.splice(i, 1);
    }
  }
}

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { scene, sun, SKY_TOP, SKY_BOTTOM } from "./core.js";
import { tiledClone } from "./textures.js";
import { pbrMaterial, boxUVs, copyUv1, leafMaterial } from "./pbr.js";


// ================================================================
// World: same arena layout as the desktop version, now dressed with a
// gradient sky, a textured ground, a distant mountain ring (so the
// arena doesn't feel like it's floating in a void), and scattered
// trees/rocks for foreground detail.
// ================================================================
export const collidables = []; // meshes the ground-detection raycast can land the player on (see the jump/gravity code)
export const solidBoxes = []; // precomputed Box3s for horizontal + ceiling collision against static structure
export const bulletBlockers = []; // meshes the shoot() raycast checks first -- anything solid stops a bullet, hit or miss
export const portals = []; // {x, y, z, r, to}, eye-height like spawn/respawn positions -- see collision.js's portalAt()
export const climbables = []; // {minX, maxX, minZ, maxZ, topY, centerX, centerZ, durationMs} -- see collision.js's climbableAt()
export const portalBeams = []; // the glowing columns, animated (a slow spin) each frame in game.js's tick()
export const treeZones = []; // {x, z} of each tree: its leaf canopy is wider than its trunk, which the bullet boxes miss (see practice.js)
export const dominationZoneMeshes = new Map(); // control point id -> beacon record {pad, ring, pylon, pillar, halo, contested}, recolored live by game.js from zoneUpdate
export const dominationBeacons = []; // the same beacon records, flattened to a list for game.js's tick() to spin/pulse each frame
// Everything the map builds lives under one group, so a different map can be swapped in (see clearWorld).
export const worldRoot = new THREE.Group();
scene.add(worldRoot);

// Registers a static mesh as real solid structure: standable from above
// (via `collidables`, used by the downward ground raycast), blocking
// horizontally / from below (via `solidBoxes`, used by the horizontal
// slide + ceiling checks), AND (unless `blocksBullets` is false) blocking
// gunfire via `bulletBlockers` -- the building's window glass opts out of
// that last part: it's still solid to walk into, but a real window pane
// wouldn't stop a bullet, and the whole point of the high ground is an
// unobstructed line of fire down through it. Moving objects (practice
// targets) deliberately don't go through this -- their Box3 would need
// recomputing every frame.
//
// `addToSolidBoxes` defaults to true but is false for the ground plane (see addGround): under
// normal footing collidesAt()'s STAND_CLEARANCE already keeps the ground from ever registering as
// "colliding" with the player standing on it, but if feet ever dip even a few cm below y=0 for any
// reason (a ground-raycast seam/gap, a brief fall before the next frame's snap catches up -- exactly
// the kind of edge case more likely while sprinting fast near a wall/ramp/structure), the ground's
// giant ~60-unit-wide Box3 would then match as "the overlapping solid". pushOutOfSolids only knows
// how to push sideways (see its own comment) -- sideways out of a box that's 30 units from center in
// every direction throws the player clear across the map, which is exactly the "sprinting near an
// object suddenly resets the view" bug this was. Leaving the ground out of solidBoxes entirely means
// that failure mode can't happen: a real embedment in actual wall/structure geometry still resolves
// normally, and anything else falls through to the existing, bounded lastSafeX/Y/Z snap-back instead.
function registerSolid(mesh, blocksBullets = true, addToSolidBoxes = true) {
  collidables.push(mesh);
  if (addToSolidBoxes) solidBoxes.push(new THREE.Box3().setFromObject(mesh));
  if (blocksBullets) bulletBlockers.push(mesh);
  return mesh;
}

// Rotated ramps need a precise oriented check, not a loose world-axis
// Box3 (see registerRamp below for why). Stored as the ramp's inverse
// world matrix + its exact local half-extents, so a query point can be
// transformed into the ramp's own local frame and checked exactly,
// regardless of which way it's tilted.
export const rampColliders = [];

// Scratch transform reused to compute each ramp segment's position+orientation matrix (see addRamp
// below) without creating a real Object3D per segment -- ramps are merged into one mesh, but every
// segment still needs its own baked transform for its chunk of that merged geometry, and
// `rampColliders` still needs its own exact inverse matrix per segment for the oriented
// stand/collision check in collision.js.
const rampTransform = new THREE.Object3D();

export function addBox(position, size, color, texture, tileSize) {
  const geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
  const matOptions = { color };
  if (texture) {
    const t = Math.max(tileSize || 2.5, 0.01);
    matOptions.map = tiledClone(texture, Math.max(size[0] / t, 0.5), Math.max(size[1] / t, 0.5));
  }
  const mat = new THREE.MeshLambertMaterial(matOptions);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(position[0], position[1], position[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh); // practice blocks live in the scene, not the map (clearWorld leaves them alone)
  return mesh;
}

// A map box can name its surface outright ("concrete", "plaster", "brushed"); otherwise the role picks it.
function pbrSurfaceSet(b) {
  return b.surface || (b.climb ? "brushed" : b.tile ? "plaster" : "concrete");
}

// The map color is a flat tint on the photo. Pulled 40% toward white so the darkest trim (#2b2b2e)
// reads as dark concrete instead of black: the photo should carry the surface, not the tint.
function pbrTint(b) {
  return new THREE.Color(parseInt(b.color.slice(1), 16)).lerp(new THREE.Color(0xffffff), 0.4);
}

// Builds just the geometry for a map box dressed with a photo PBR set (towers read as brushed
// concrete, the multi-floor building as plaster, walls/cover/floors as concrete), already baked to
// its final world position so many of these can be merged into one BufferGeometry/draw call --
// see the "PBR box batching" block in buildWorld() below for why that matters here: a map built
// from dozens of individually-authored boxes used to mean dozens of separate draw calls (and, with
// shadows on, a second depth-pass draw call each) for geometry that's otherwise static for the
// whole match.
function pbrBoxGeometry(b) {
  const [sx, sy, sz] = b.s;
  const t = Math.max(b.tile || 2.5, 0.01);
  const geo = boxUVs(new THREE.BoxGeometry(sx, sy, sz), sx, sy, sz, t);
  geo.translate(b.c[0], b.c[1], b.c[2]);
  return geo;
}

// ================================================================

// ---- Sky dome: vertical gradient instead of a single flat color ----
function addSkyDome() {
  const geo = new THREE.SphereGeometry(300, 24, 16);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      topColor: { value: new THREE.Color(SKY_TOP) },
      bottomColor: { value: new THREE.Color(SKY_BOTTOM) },
      offset: { value: 20 },
      exponent: { value: 0.6 },
      // Matches core.js's directional "sun" light's fixed position -- a static direction is fine
      // here since that light never moves.
      sunDirection: { value: sun.position.clone().normalize() }
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 bottomColor;
      uniform float offset;
      uniform float exponent;
      uniform vec3 sunDirection;
      varying vec3 vWorldPosition;
      void main() {
        vec3 dir = normalize(vWorldPosition + vec3(0.0, offset, 0.0));
        vec3 skyColor = mix(bottomColor, topColor, max(pow(max(dir.y, 0.0), exponent), 0.0));
        // Sun glow: a tight bright core plus a soft wider halo around the light's direction, so the
        // sky reads as lit by something instead of a flat gradient with nothing in it. Cheap --
        // one dot product and two pow()s per sky-dome fragment, and the dome is only ever a few
        // thousand pixels of screen space, mostly skipped where terrain/buildings cover it.
        float sunAmount = max(dot(dir, sunDirection), 0.0);
        vec3 glow = vec3(1.0, 0.96, 0.82) * pow(sunAmount, 700.0) * 2.2;
        glow += vec3(1.0, 0.9, 0.68) * pow(sunAmount, 10.0) * 0.3;
        gl_FragColor = vec4(skyColor + glow, 1.0);
      }
    `,
    side: THREE.BackSide,
    fog: false
  });
  scene.add(new THREE.Mesh(geo, mat));
}
addSkyDome();


function addGround(box) {
  // One grass tile every ~6 world units, so the ground doesn't read as a single smeared photo.
  const geo = boxUVs(new THREE.BoxGeometry(...box.s), box.s[0], box.s[1], box.s[2], 6);
  const mat = pbrMaterial("grass", 0xb4e07a, 1, 1);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(...box.c);
  worldRoot.add(mesh);
  registerSolid(mesh, true, false); // not in solidBoxes -- see registerSolid's comment
}

// ---- Grass tufts: a scatter of small cutout cards standing on the ground, so flat-on-approach
// terrain (the photo grass texture, tiled, is still a flat plane under the player's feet) reads
// with some actual height/detail instead of just a textured floor. Purely decorative, like the
// tree canopy cards above -- not registered in collidables/solidBoxes/bulletBlockers, so this never
// touches standing height or bullet raycasts, and doesn't cast/receive shadows (same "small
// decorative object" opt-out as tree trunks/rocks -- see addTree/addRock).
let grassBladeTex = null;
function grassBladeTexture() {
  if (!grassBladeTex) {
    // Drawn, not photographed: a tiny canvas with 3 tapered blade shapes. The canvas's own alpha
    // channel (opaque blade, transparent background) doubles as the cutout mask, so this needs only
    // one texture where the photo leaf cards (JPEGs, no alpha channel) needed a separate opacity map.
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, size, 0, 0);
    grad.addColorStop(0, "#4c6a2c");
    grad.addColorStop(1, "#9ec25c");
    ctx.fillStyle = grad;
    for (let i = 0; i < 3; i++) {
      const bx = 12 + i * 16;
      const lean = (i - 1) * 9;
      ctx.beginPath();
      ctx.moveTo(bx - 5, size);
      ctx.quadraticCurveTo(bx + lean, size * 0.4, bx + lean * 0.6, 1);
      ctx.quadraticCurveTo(bx + lean + 6, size * 0.4, bx + 6, size);
      ctx.closePath();
      ctx.fill();
    }
    grassBladeTex = new THREE.CanvasTexture(canvas);
    grassBladeTex.colorSpace = THREE.SRGBColorSpace;
  }
  return grassBladeTex;
}

let grassMat = null;
function grassMaterial() {
  if (!grassMat) {
    grassMat = new THREE.MeshStandardMaterial({
      map: grassBladeTexture(), transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
      roughness: 0.85, metalness: 0
    });
  }
  return grassMat;
}

const grassBladeGeo = (() => {
  const geo = new THREE.PlaneGeometry(0.4, 0.5);
  geo.translate(0, 0.25, 0); // pivot at the base so instances plant into the ground, not through it
  return geo;
})();

// 420 tufts across the whole 60x60 arena ground is a sparse scatter, not full coverage -- enough to
// break up the flat tiled-photo look near walkways without adding a meaningfully expensive amount
// of alpha-tested overdraw (one InstancedMesh, one draw call, same technique as the tree canopies).
const GRASS_TUFT_COUNT = 420;

function addGrassTufts(box) {
  const [cx, , cz] = box.c;
  const [sx, , sz] = box.s;
  const halfX = sx / 2 - 1; // stay a little clear of the arena's outer edge
  const halfZ = sz / 2 - 1;
  const rnd = seeded(20260501); // fixed seed -- same scatter on every load, like the tree canopies
  const tufts = new THREE.InstancedMesh(grassBladeGeo, grassMaterial(), GRASS_TUFT_COUNT);
  const dummy = new THREE.Object3D();
  const shade = new THREE.Color();
  for (let i = 0; i < GRASS_TUFT_COUNT; i++) {
    dummy.position.set(cx + (rnd() * 2 - 1) * halfX, box.c[1] + box.s[1] / 2, cz + (rnd() * 2 - 1) * halfZ);
    dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
    const s = 0.8 + rnd() * 0.8;
    dummy.scale.set(s, s * (0.85 + rnd() * 0.4), s);
    dummy.updateMatrix();
    tufts.setMatrixAt(i, dummy.matrix);
    shade.setHSL(0.27 + rnd() * 0.05, 0.4 + rnd() * 0.25, 0.32 + rnd() * 0.15);
    tufts.setColorAt(i, shade);
  }
  tufts.instanceMatrix.needsUpdate = true;
  tufts.instanceColor.needsUpdate = true;
  tufts.castShadow = false;
  tufts.receiveShadow = false;
  worldRoot.add(tufts);
}

// ---- Distant mountain ring -- breaks the "floating in a void" look ----
// Real-hardware profiling (see the perf report) found the per-draw-call cost of 16 individually
// authored cone meshes was measurable even though each is cheap geometry -- every one of them is
// also a separate pipeline/texture-binding state change (same "rock" PBR set, but each call built
// its own material instance). Baking each cone's position/rotation into its own copy of the
// geometry and merging them into one mesh (same technique as the PBR box batching and ramps below)
// turns that into a single draw call with a single shared material, same look, same per-vertex UVs.
function addMountains() {
  const count = 16;
  const radius = 78;
  const geometries = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const dist = radius + ((i * 37) % 17) - 8;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist;
    const h = 20 + ((i * 53) % 20);
    const r = 10 + ((i * 29) % 8);
    const sides = 5 + (i % 3);
    const geo = copyUv1(new THREE.ConeGeometry(r, h, sides));
    const transform = new THREE.Object3D();
    transform.position.set(x, h / 2 - 2, z);
    transform.rotation.y = i * 0.7;
    transform.updateMatrix();
    geo.applyMatrix4(transform.matrix);
    geometries.push(geo);
  }
  // One shared repeat for the whole merged ring (the old per-cone r/3,h/3 tiling varied slightly by
  // each cone's own size) -- at this distance, faded by fog, the difference isn't visible, and a
  // fixed 6x6 sits in the middle of the old per-cone range.
  const mesh = new THREE.Mesh(mergeGeometries(geometries, false), pbrMaterial("rock", 0x8a94aa, 6, 6));
  worldRoot.add(mesh);
}

// ---- Scattered trees and rocks for foreground detail ----
// Small seeded PRNG (mulberry32) so every tree's canopy comes out the same on every load.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A canopy of leaf cards (one photo leaf each) scattered over a shell around the crown. One
// InstancedMesh per tree, so the whole crown is a single draw call.
const CANOPY_CARDS = 70;
const CANOPY_CENTER_Y = 2.5;
const leafCard = copyUv1(new THREE.PlaneGeometry(1, 1));
// The leaf photo holds two leaves side by side; each card uses the left one.
{
  const uv = leafCard.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 0.5);
}
function addCanopy(group, seed) {
  const rnd = seeded(seed);
  const cards = new THREE.InstancedMesh(leafCard, leafMaterial(), CANOPY_CARDS);
  const dummy = new THREE.Object3D();
  const center = new THREE.Vector3(0, CANOPY_CENTER_Y, 0);
  const shade = new THREE.Color();
  for (let i = 0; i < CANOPY_CARDS; i++) {
    // Random direction on the sphere, pushed out to the crown's surface.
    const u = rnd() * 2 - 1;
    const phi = rnd() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const dir = new THREE.Vector3(s * Math.cos(phi), u * 0.8, s * Math.sin(phi));
    dummy.position.copy(center).addScaledVector(dir, 0.85 + rnd() * 0.4);
    dummy.lookAt(center.clone().addScaledVector(dir, 2));
    dummy.rotateZ(rnd() * Math.PI * 2); // random roll so the leaves don't line up
    dummy.scale.setScalar(0.7 + rnd() * 0.5);
    dummy.updateMatrix();
    cards.setMatrixAt(i, dummy.matrix);
    // Slight per-leaf variation in green so the crown isn't one flat color.
    shade.setHSL(0.24 + rnd() * 0.05, 0.45 + rnd() * 0.2, 0.25 + rnd() * 0.15);
    cards.setColorAt(i, shade);
  }
  cards.instanceMatrix.needsUpdate = true;
  cards.instanceColor.needsUpdate = true;
  group.add(cards);
}

function addTree(x, z) {
  treeZones.push({ x, z });
  const group = new THREE.Group();
  const trunk = new THREE.Mesh(
    copyUv1(new THREE.CylinderGeometry(0.15, 0.22, 1.6, 6)),
    pbrMaterial("bark", 0xffffff, 1, 2)
  );
  trunk.position.y = 0.8;
  // A 0.15-0.22 radius trunk's shadow is a thin sliver nobody would notice missing in a
  // fast-paced shooter -- see the shadowCaster opt-out below (real-hardware profiling found each
  // extra shadow-depth draw call across 10 trees + 5 rocks measurable, same per-draw-call cost
  // that justified merging the mountain ring above).
  trunk.userData.noShadowCast = true;
  group.add(trunk);
  addCanopy(group, Math.round(x * 100) * 1000 + Math.round(z * 100));
  group.position.set(x, 0, z);
  worldRoot.add(group);
  // Bullet-blocking only -- deliberately not registerSolid(), so trees
  // don't also become standable/walk-collision geometry (not asked for).
  bulletBlockers.push(group);
}

function addRock(x, z, scale) {
  const rock = new THREE.Mesh(
    copyUv1(new THREE.DodecahedronGeometry(0.6 * scale, 0)),
    pbrMaterial("rock", 0x8a8a86, 1, 1)
  );
  rock.position.set(x, 0.3 * scale, z);
  rock.rotation.set(scale * 1.3, scale * 2.1, 0);
  rock.userData.noShadowCast = true; // see the trunk comment in addTree -- same small-object opt-out
  worldRoot.add(rock);
  bulletBlockers.push(rock);
}

// ---- Portals: a glowing floor pad + an energy column, purely visual -- not solid and not a
// bullet-blocker. The teleport itself is a plain position check (see collision.js's portalAt()),
// resolved locally for feel and confirmed/corrected by the server in PvP (see GameServer.java).
const EYE_HEIGHT = 1.7; // matches game.js -- portal centers (like spawn/respawn positions) are eye-height
const PORTAL_GLOW = 0x54ccf2;

function addPortal(p) {
  const feetY = p.c[1] - EYE_HEIGHT;

  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(p.r, p.r, 0.06, 24),
    new THREE.MeshBasicMaterial({ color: PORTAL_GLOW })
  );
  pad.position.set(p.c[0], feetY + 0.03, p.c[2]);
  worldRoot.add(pad);

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(p.r * 0.55, p.r * 0.55, 3.2, 24, 1, true),
    new THREE.MeshBasicMaterial({
      color: PORTAL_GLOW, transparent: true, opacity: 0.25, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  beam.position.set(p.c[0], feetY + 1.6, p.c[2]);
  worldRoot.add(beam);
  portalBeams.push(beam);

  portals.push({ x: p.c[0], y: p.c[1], z: p.c[2], r: p.r, to: p.to });
}

// ---- Domination control points: a pylon-and-light-pillar beacon per point, built neutral gray and
// recolored live by game.js's updateZoneMeshes() from the server's zoneUpdate broadcast. Purely
// visual/client-side -- the server only ever sees cp.c[0]/cp.c[2] (2D capture-radius check) and never
// this geometry, so nothing here touches the wire protocol. cp.c[1] is the point's ground height
// (0 everywhere on Arena's flat terrain); every mesh is anchored off that directly, not eye height.
const ZONE_NEUTRAL = 0x999999;

/** Builds the pylon/ring/light-pillar beacon for every control point in `MAP.domination` (no-op if
 * the map has no such section). Deliberately NOT called from buildWorld() -- Arena is shared by
 * FFA and Aim Training too, and beacons sized/placed for Domination's capture radii have no
 * business appearing in those modes. game.js calls this itself, only once it knows from the
 * server's `welcome.gameMode` that the current match actually IS Domination -- see its
 * handleServerMessage() and leaveGame(). */
export function buildDominationBeacons(MAP) {
  const dom = MAP && MAP.domination;
  if (!dom || !dom.controlPoints) return;
  dom.controlPoints.forEach((cp) => addControlPointBeacon(cp));
}

/** Removes whatever buildDominationBeacons() last built, independent of a full buildWorld()/
 * clearWorld() cycle -- so leaving a Domination match (or getting a non-Domination `welcome`)
 * can drop the beacons without tearing down and rebuilding the rest of the map underneath them. */
export function clearDominationBeacons() {
  for (const beacon of dominationBeacons) {
    worldRoot.remove(beacon.group);
    beacon.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
  }
  dominationZoneMeshes.clear();
  dominationBeacons.length = 0;
}

function addControlPointBeacon(cp) {
  const [cx, groundY, cz] = cp.c;
  const group = new THREE.Group();
  group.position.set(cx, groundY, cz);
  worldRoot.add(group);

  // Ground pad: a soft tinted fill across the whole capture radius -- low opacity so the ground
  // texture still reads through it; this is "you're standing in the zone," not the zone's edge.
  const pad = new THREE.Mesh(
    new THREE.CircleGeometry(cp.r, 32),
    new THREE.MeshBasicMaterial({ color: ZONE_NEUTRAL, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false })
  );
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.03; // just above the ground, avoids z-fighting
  group.add(pad);

  // Rim ring: a crisp bright line right at the capture boundary -- the part that actually reads
  // "this is the edge of the zone" at a glance, instead of a flat disc blending into the ground.
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(cp.r * 0.9, cp.r, 48),
    new THREE.MeshBasicMaterial({ color: ZONE_NEUTRAL, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.04;
  group.add(ring);

  // Beacon pylon: a faceted crystal column at the center. Its 6 flat facets catch the scene's
  // lights unevenly as it slowly spins (see game.js's tick()), which is what actually makes the
  // spin readable -- a smooth cylinder spinning under flat lighting would look perfectly static.
  const pylonHeight = 1.7;
  const pylon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.28, pylonHeight, 6),
    new THREE.MeshStandardMaterial({ color: ZONE_NEUTRAL, emissive: ZONE_NEUTRAL, emissiveIntensity: 0.6, roughness: 0.3, metalness: 0.4 })
  );
  pylon.position.y = pylonHeight / 2;
  pylon.castShadow = true;
  group.add(pylon);

  // Light pillar: a tall, soft additive column that reads from clear across the map, over cover
  // and through a firefight -- color alone says who owns the point, opacity/pulse says it's hot.
  const pillarHeight = 16;
  const pillar = new THREE.Mesh(
    new THREE.CylinderGeometry(cp.r * 0.16, cp.r * 0.16, pillarHeight, 16, 1, true),
    new THREE.MeshBasicMaterial({
      color: ZONE_NEUTRAL, transparent: true, opacity: 0.14, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  pillar.position.y = pillarHeight / 2;
  group.add(pillar);

  // Halo: a thin ring hovering around the pylon -- static geometry, but its color/opacity still
  // carries the owner/contested state, same as everything else here.
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(cp.r * 0.4, 0.035, 8, 32),
    new THREE.MeshBasicMaterial({
      color: ZONE_NEUTRAL, transparent: true, opacity: 0.7, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 1.15;
  group.add(halo);

  const beacon = { group, pad, ring, pylon, pillar, halo, contested: false };
  dominationZoneMeshes.set(cp.id, beacon);
  dominationBeacons.push(beacon);
}

// General start/end ramp builder: position it at the segment's midpoint
// and orient it with lookAt so the math works for any direction/slope
// without hand-computing rotation angles. Appends this segment's (already
// world-positioned) geometry to `outGeometries` instead of building its own mesh -- see the
// "ramp batching" comment in buildWorld() for why -- and still registers its own exact
// rampColliders entry, same as before.
function addRamp(start, end, width, thickness, outGeometries) {
  const startV = new THREE.Vector3(...start);
  const endV = new THREE.Vector3(...end);
  const length = Math.max(startV.distanceTo(endV), 0.01);
  const mid = new THREE.Vector3().addVectors(startV, endV).multiplyScalar(0.5);
  rampTransform.position.copy(mid);
  rampTransform.lookAt(startV);
  rampTransform.updateMatrixWorld(true); // never parented/added to the scene, so this just resolves matrixWorld = matrix
  // Deliberately NOT registerSolid()/solidBoxes: an inclined shape's axis-aligned Box3
  // has to span its full rise (loose bounding box around a rotated
  // shape), which would block the player from walking along the ramp at
  // almost any point on it. rampColliders instead checks collision in
  // the ramp's own local (unrotated) frame, so it can tell "standing on
  // this ramp's surface" apart from "a different ramp/level happens to
  // pass through this same space at head height" -- which a simple
  // world-axis box couldn't distinguish at all.
  rampColliders.push({
    invMatrix: new THREE.Matrix4().copy(rampTransform.matrixWorld).invert(),
    halfW: width / 2,
    halfT: thickness / 2,
    halfL: length / 2
  });
  const geo = boxUVs(new THREE.BoxGeometry(width, thickness, length), width, thickness, length, 2.5);
  geo.applyMatrix4(rampTransform.matrixWorld);
  outGeometries.push(geo);
}

export function buildWorld(MAP) {
  addMountains();
  // ---- Build the world from the shared map file (web/map.json) ----
  // The server loads this exact file for bullet blocking, spawn safety, and
  // movement validation, so walls/building/ramps/trees/rocks only ever
  // need to be defined once. Boxes: c = center, s = size; `glass` panes
  // and anything with bullets:false are walk-solid but don't stop gunfire.
  //
  // PBR box batching: a map's walls/floors/cover are dozens of individually-authored boxes, but
  // addPbrBox's material only ever varies by (surface set, tint, whether it blocks bullets) --
  // UV tiling is baked per-vertex via boxUVs() below, not via the material's repeat, so boxes with
  // different `tile` values can still safely share one mesh. Grouping by that key and merging into
  // one BufferGeometry/draw call per group (instead of one per box -- each of which was also a
  // second draw call in the shadow depth pass) is a big cut in draw calls on a map like the
  // climbable tower or the multi-floor building, which are each dozens of boxes. Each box's own
  // Box3 still goes into `solidBoxes` individually below, so walk/ceiling collision per-box is
  // completely unaffected -- only the visual mesh (and its one shared entry in
  // `collidables`/`bulletBlockers`, needed for raycasting) is batched.
  const pbrGroups = new Map();
  MAP.boxes.forEach((b) => {
    if (b.kind === "ground") {
      addGround(b);
      addGrassTufts(b);
    } else if (b.glass) {
      // Real glass isn't a flat tinted color -- it's mostly what it reflects. Low roughness +
      // a touch of metalness picks up the sky environment map (see core.js) as a soft reflection
      // and gives the pane a believable Fresnel brightening at grazing viewing angles, instead of
      // the old uniform-opacity cyan box. Still cheap: no transmission/refraction (which would cost
      // an extra background render pass per pane), just the same lit-material shader every other
      // PBR surface here already pays for.
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(...b.s),
        new THREE.MeshStandardMaterial({
          color: 0x8fd0e6, transparent: true, opacity: 0.3,
          roughness: 0.08, metalness: 0.2, envMapIntensity: 1.6
        })
      );
      glass.position.set(...b.c);
      worldRoot.add(glass);
      registerSolid(glass, b.bullets !== false);
    } else {
      const blocksBullets = b.bullets !== false;
      const set = pbrSurfaceSet(b);
      const tint = pbrTint(b);
      const key = set + "|" + tint.getHexString() + "|" + blocksBullets;
      let group = pbrGroups.get(key);
      if (!group) {
        group = { set, tint, blocksBullets, geometries: [] };
        pbrGroups.set(key, group);
      }
      group.geometries.push(pbrBoxGeometry(b));
      solidBoxes.push(new THREE.Box3(
        new THREE.Vector3(b.c[0] - b.s[0] / 2, b.c[1] - b.s[1] / 2, b.c[2] - b.s[2] / 2),
        new THREE.Vector3(b.c[0] + b.s[0] / 2, b.c[1] + b.s[1] / 2, b.c[2] + b.s[2] / 2)
      ));
    }
    if (b.climb) {
      climbables.push({
        minX: b.c[0] - b.s[0] / 2, maxX: b.c[0] + b.s[0] / 2,
        minZ: b.c[2] - b.s[2] / 2, maxZ: b.c[2] + b.s[2] / 2,
        topY: b.c[1] + b.s[1] / 2, centerX: b.c[0], centerZ: b.c[2],
        durationMs: b.climb
      });
    }
  });
  for (const group of pbrGroups.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(group.geometries, false), pbrMaterial(group.set, group.tint, 1, 1));
    worldRoot.add(mesh);
    collidables.push(mesh);
    if (group.blocksBullets) bulletBlockers.push(mesh);
  }

  MAP.trees.forEach(([x, z]) => addTree(x, z));
  MAP.rocks.forEach(([x, z, s]) => addRock(x, z, s));

  // Ramp batching: one spiral staircase can be 50+ short segments (see map.json) -- merged into a
  // single mesh for the same reason as the PBR boxes above. `rampColliders` (what
  // collidesWithRamps()/findGroundY() in collision.js actually check against) still gets one exact
  // entry per segment via addRamp(); only the visual mesh is batched here.
  const rampGeometries = [];
  MAP.ramps.forEach((r) => addRamp(r.a, r.b, r.w, r.t, rampGeometries));
  if (rampGeometries.length) {
    const rampMesh = new THREE.Mesh(mergeGeometries(rampGeometries, false), pbrMaterial("concrete", 0xb4b1a8, 1, 1));
    worldRoot.add(rampMesh);
    collidables.push(rampMesh);
    bulletBlockers.push(rampMesh);
  }

  (MAP.portals || []).forEach((p) => addPortal(p));

  // Domination's control-point beacons are NOT built here -- see buildDominationBeacons() below.
  // Arena (this map) is shared by FFA and Aim Training, which must never show them.

  // Shadows: everything opaque casts and receives; transparent things (window glass, the portal
  // beam) are excluded from casting -- an opaque shadow from something see-through looks wrong.
  // userData.noShadowCast (tree trunks, rocks -- see addTree/addRock) opts small decorative meshes
  // out of the shadow depth pass too: each is still a full extra draw call in that pass for a
  // shadow sliver nobody would notice missing.
  worldRoot.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = !obj.userData.noShadowCast && !(obj.material && obj.material.transparent);
    obj.receiveShadow = true;
  });
}

// Removes the current map's meshes and empties every collision and trigger list, so buildWorld() can
// build another map in its place. The shared materials and textures stay cached.
export function clearWorld() {
  for (const child of [...worldRoot.children]) {
    worldRoot.remove(child);
    child.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
  }
  treeZones.length = 0;
  dominationZoneMeshes.clear();
  for (const list of [collidables, solidBoxes, bulletBlockers, portals, climbables, portalBeams, rampColliders, dominationBeacons]) {
    list.length = 0;
  }
}

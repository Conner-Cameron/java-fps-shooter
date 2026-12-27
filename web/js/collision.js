import * as THREE from "three";
import { collidables, solidBoxes, rampColliders, portals, climbables } from "./world.js";

const GROUND_PROBE_UP = 0.4;   // cast the ray from this far above current feet
const GROUND_SNAP_MARGIN = 0.1; // a little slack beyond this frame's fall distance
const DOWN = new THREE.Vector3(0, -1, 0);
const groundProbeOrigin = new THREE.Vector3();
const groundRaycaster = new THREE.Raycaster();

// How far past a ramp segment's own nominal half-length (along its own length axis only) the
// ground probe looks for its surface. Closes a real gap: a consecutive pair of spiral-staircase
// ramp segments only share their exact centerline joint point, and each segment turns a few
// degrees relative to its neighbor, so their flat end caps -- both containing that shared point
// but tilted apart -- don't quite meet away from the centerline (worst toward the outside of each
// turn). A plain raycast against the visible mesh has no tolerance for that at all, so hugging the
// outside of a turn could find no ground right at a seam and fall through. Doesn't change a
// ramp's visible size or (via RAMP_STAND_CLEARANCE below) let the player stand somewhere that
// reads as obviously wrong.
const RAMP_SEAM_PAD = 0.3;
const rampRayLocalOrigin = new THREE.Vector3();
const rampRayLocalDir = new THREE.Vector3();

/** Ray-vs-OBB entry distance (front faces only, matching a raycast against the mesh) in this
 * ramp's own local frame, with its length axis padded by RAMP_SEAM_PAD -- or -1 for no hit. */
function rampRayEntryDistance(r, origin, dir, far) {
  rampRayLocalOrigin.copy(origin).applyMatrix4(r.invMatrix);
  rampRayLocalDir.copy(dir).transformDirection(r.invMatrix);
  const lo = rampRayLocalOrigin, ld = rampRayLocalDir;
  const min = [-r.halfW, -r.halfT, -r.halfL - RAMP_SEAM_PAD];
  const max = [r.halfW, r.halfT, r.halfL + RAMP_SEAM_PAD];
  const o = [lo.x, lo.y, lo.z], d = [ld.x, ld.y, ld.z];
  let tmin = -Infinity, tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < min[i] || o[i] > max[i]) return -1;
    } else {
      let t1 = (min[i] - o[i]) / d[i], t2 = (max[i] - o[i]) / d[i];
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  if (tmin < 0 || tmin > far) return -1;
  return tmin;
}

// Casts down from just above the player's current feet, far enough to
// cover however much they're about to fall/step down this frame -- not
// from high above, which would incorrectly detect a floor several
// stories up as "the ground" while standing on the level beneath it.
export function findGroundY(x, z, feetY, fallDistance) {
  groundProbeOrigin.set(x, feetY + GROUND_PROBE_UP, z);
  groundRaycaster.set(groundProbeOrigin, DOWN);
  const far = GROUND_PROBE_UP + fallDistance + GROUND_SNAP_MARGIN;
  groundRaycaster.far = far;
  const hits = groundRaycaster.intersectObjects(collidables, false);
  let best = hits.length > 0 ? hits[0].distance : Infinity;
  // The mesh raycast above already finds most ramp surfaces directly; this analytic, padded check
  // is only a safety net for the seam gap described above (see RAMP_SEAM_PAD).
  for (let i = 0; i < rampColliders.length; i++) {
    const t = rampRayEntryDistance(rampColliders[i], groundProbeOrigin, DOWN, far);
    if (t >= 0 && t < best) best = t;
  }
  return best === Infinity ? null : groundProbeOrigin.y - best;
}

// Horizontal collision + ceiling detection against `solidBoxes` -- the
// player is approximated as a vertical cylinder (radius + height), which
// in turn is approximated as an axis-aligned box for these checks. Both
// are standard, cheap simplifications for a simple FPS controller.
const PLAYER_RADIUS = 0.35;
export const PLAYER_HEIGHT = 1.8;
// The floor/slab/ramp the player is currently standing on is itself in
// solidBoxes -- its top surface sits exactly at the player's feet, so
// without this small gap, standing still would count as "colliding with
// the ground" and block all horizontal movement. Starting the check
// box just above the feet avoids that without weakening real wall
// detection at all (walls span well past this tiny margin anyway).
const STAND_CLEARANCE = 0.05;
const playerBox = new THREE.Box3();

// Ramps get their own precise check in each ramp's own local (unrotated)
// frame: transform the player's feet/head into that frame, and compare
// against the ramp's exact half-extents there. This is what correctly
// tells "standing on this ramp's own sloped surface" (local Y at/above
// its local top face) apart from "some other loop of the spiral passes
// through this same world-space region at the wrong height" (local Y
// deep inside or below the slab) -- a loose world-axis box can't make
// that distinction at all, which is exactly what let players walk
// straight through staircase levels that weren't at their own height.
const rampLocalFeet = new THREE.Vector3();
const rampLocalHead = new THREE.Vector3();
// Generous on purpose: a consecutive pair of spiral-staircase ramp segments only share their exact
// centerline joint point, so away from the centerline (hugging either edge) each segment's own
// true top surface can sit up to ~0.3 off from its neighbor's at the seam (the segments turn a few
// degrees relative to each other; see RAMP_SEAM_PAD above). This threshold has to clear that seam
// mismatch so a correctly-standing player isn't vetoed by the adjacent segment, while staying
// nowhere near the ~3.4 vertical gap between one full loop of the spiral and the next, which is
// what this check still must tell apart.
const RAMP_STAND_CLEARANCE = 0.35;

export function collidesWithRamps(x, feetY, headY, z) {
  for (let i = 0; i < rampColliders.length; i++) {
    const r = rampColliders[i];
    rampLocalFeet.set(x, feetY, z).applyMatrix4(r.invMatrix);
    if (Math.abs(rampLocalFeet.x) > r.halfW + PLAYER_RADIUS) continue;
    if (Math.abs(rampLocalFeet.z) > r.halfL + PLAYER_RADIUS + RAMP_SEAM_PAD) continue;
    if (rampLocalFeet.y >= r.halfT - RAMP_STAND_CLEARANCE) continue; // at/above this ramp's own surface

    rampLocalHead.set(x, headY, z).applyMatrix4(r.invMatrix);
    if (rampLocalHead.y <= -r.halfT) continue; // entirely below this ramp's underside

    return true; // body intersects this ramp's solid slab at the wrong height
  }
  return false;
}

/** True if (x,z) is within some ramp's own (padded) footprint and feetY is at/above that ramp's
 * own top surface there -- the same "standing on it" condition collidesWithRamps uses to not
 * block. A ramp built against the side of a solid block (the warehouse's bunker ramp) shares that
 * block's footprint by design -- the block is what the ramp climbs up the face of -- so standing
 * on (or above) the ramp's own surface always wins over the block's full-height solid, or the ramp
 * would be permanently walled off at its own base. */
function standingOnRamp(x, feetY, z) {
  for (let i = 0; i < rampColliders.length; i++) {
    const r = rampColliders[i];
    rampLocalFeet.set(x, feetY, z).applyMatrix4(r.invMatrix);
    if (Math.abs(rampLocalFeet.x) > r.halfW + PLAYER_RADIUS) continue;
    if (Math.abs(rampLocalFeet.z) > r.halfL + PLAYER_RADIUS + RAMP_SEAM_PAD) continue;
    if (rampLocalFeet.y >= r.halfT - RAMP_STAND_CLEARANCE) return true;
  }
  return false;
}

export function collidesAt(x, feetY, z) {
  const headY = feetY + PLAYER_HEIGHT;
  playerBox.min.set(x - PLAYER_RADIUS, feetY + STAND_CLEARANCE, z - PLAYER_RADIUS);
  playerBox.max.set(x + PLAYER_RADIUS, headY, z + PLAYER_RADIUS);
  for (let i = 0; i < solidBoxes.length; i++) {
    if (playerBox.intersectsBox(solidBoxes[i])) {
      if (standingOnRamp(x, feetY, z)) continue;
      return true;
    }
  }
  return collidesWithRamps(x, feetY, headY, z);
}

// Is there a solid ceiling between the player's current head height and
// where their head would end up this frame? Returns the lowest such
// ceiling's underside, or null if the way up is clear.
export function findCeilingY(x, z, headY, proposedHeadY) {
  let closest = null;
  for (let i = 0; i < solidBoxes.length; i++) {
    const b = solidBoxes[i];
    if (x + PLAYER_RADIUS < b.min.x || x - PLAYER_RADIUS > b.max.x) continue;
    if (z + PLAYER_RADIUS < b.min.z || z - PLAYER_RADIUS > b.max.z) continue;
    if (b.min.y >= headY && b.min.y <= proposedHeadY) {
      if (closest === null || b.min.y < closest) closest = b.min.y;
    }
  }
  return closest;
}

// Portals need no input beyond touching them: a generous vertical reach (the same tolerance
// GameServer.java uses for its own, authoritative check) so jumping through one still counts.
const PORTAL_VERT_TOLERANCE = 1.2;

export function portalAt(eyeX, eyeY, eyeZ) {
  for (const p of portals) {
    const dx = eyeX - p.x, dz = eyeZ - p.z;
    if (dx * dx + dz * dz <= p.r * p.r && Math.abs(eyeY - p.y) <= PORTAL_VERT_TOLERANCE) return p;
  }
  return null;
}

// How close (from the box's nearest face, not its center) counts as "in reach" to climb it.
const CLIMB_RANGE = 1.3;
const EYE_HEIGHT_FOR_CLIMB = 1.7; // matches game.js's EYE_HEIGHT
// Once feet are this close to the top, treat it as already climbed (stops an immediate re-trigger).
const CLIMB_LAND_MARGIN = 0.3;

/** The climbable box `eyeY` (converted to feet) is within reach of and still below the top of, or null. */
export function climbableAt(eyeX, eyeY, eyeZ) {
  const feetY = eyeY - EYE_HEIGHT_FOR_CLIMB;
  for (const c of climbables) {
    if (feetY >= c.topY - CLIMB_LAND_MARGIN) continue;
    const nearestX = Math.max(c.minX, Math.min(eyeX, c.maxX));
    const nearestZ = Math.max(c.minZ, Math.min(eyeZ, c.maxZ));
    const dx = eyeX - nearestX, dz = eyeZ - nearestZ;
    if (dx * dx + dz * dz <= CLIMB_RANGE * CLIMB_RANGE) return c;
  }
  return null;
}

// If the standing body at (x, feetY, z) overlaps a solid box (say, it fell past the side of a block
// it had just walked off), returns the nearest horizontally clear spot -- the smallest push out of
// that box -- or null if nothing is overlapped. Lets the player slide free of a block's side
// instead of being snapped back onto it.
function findOverlappingBox(x, feetY, z) {
  playerBox.min.set(x - PLAYER_RADIUS, feetY + STAND_CLEARANCE, z - PLAYER_RADIUS);
  playerBox.max.set(x + PLAYER_RADIUS, feetY + PLAYER_HEIGHT, z + PLAYER_RADIUS);
  for (let i = 0; i < solidBoxes.length; i++) {
    if (playerBox.intersectsBox(solidBoxes[i])) {
      if (standingOnRamp(x, feetY, z)) continue;
      return solidBoxes[i];
    }
  }
  return null;
}

// A genuine "slide off the side of a block" push is never more than the box's own half-width/depth
// plus a hair -- a handful of meters at most for anything this game places. Any computed push
// farther than this means the matched box was never a real wall to slide off in the first place
// (ground is kept out of solidBoxes entirely -- see registerSolid's comment -- but this is a second,
// independent guard against any other oversized box doing the same thing): treat it as "no safe push
// found" so the caller's bounded lastSafeX/Y/Z snap-back runs instead of teleporting the player
// across the map.
const MAX_PUSH_DISTANCE = 5;

export function pushOutOfSolids(x, feetY, z) {
  let px = x, pz = z, moved = false;
  for (let pass = 0; pass < 3; pass++) {
    const b = findOverlappingBox(px, feetY, pz);
    if (!b) break;
    const r = PLAYER_RADIUS + 0.002;
    const options = [
      { x: b.min.x - r, z: pz }, { x: b.max.x + r, z: pz },
      { x: px, z: b.min.z - r }, { x: px, z: b.max.z + r }
    ];
    let best = options[0], bestD = Infinity;
    for (const o of options) {
      const d = Math.hypot(o.x - px, o.z - pz);
      if (d < bestD) { bestD = d; best = o; }
    }
    if (bestD > MAX_PUSH_DISTANCE) return null;
    moved = true;
    px = best.x;
    pz = best.z;
  }
  return moved ? { x: px, z: pz } : null;
}

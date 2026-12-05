// ================================================================
// Game session: owns the mutable state (weapon/ammo, look angles, movement,
// networking state) plus input handling, the movement/physics loop, combat
// (shoot / melee) and the server-message handler. Everything else is split
// into single-purpose modules under js/:
//
//   core.js         renderer, scene, camera, lights
//   weapons.js      WEAPONS stat table (mirrors GameServer.java's tables)
//   textures.js     procedural canvas textures
//   world.js        map.json -> scene, plus the solid/bullet-blocker lists
//   collision.js    ground / wall / ceiling / ramp collision queries
//   practice.js     Aim Training target blocks
//   playerModel.js  remote-player avatar model
//   weaponModels.js first-person gun models, animation, loadout icons
//   audio.js        synthesized gunshot / reload / melee / hit sounds
//   hud.js          in-game HUD rendering (values in, DOM out)
//   screens.js      pre-game menu flow (mode -> loadout -> setup)
//   net.js          WebSocket transport
// ================================================================

import * as THREE from "three";
import { renderer, scene, camera, BASE_FOV, renderFrame } from "./js/core.js";
import { spawnTracer, spawnImpactSparks, spawnMuzzleSmoke, updateVfx } from "./js/vfx.js";
import { WEAPONS, KNIFE_INDEX } from "./js/weapons.js";
import { hazardTexture } from "./js/textures.js";
import { playGunshot, playReloadSound, playMeleeSwing, playHitTick, resumeAudio } from "./js/audio.js";
import {
  bulletBlockers, addBox, buildWorld, clearWorld, portalBeams, dominationZoneMeshes, dominationBeacons,
  buildDominationBeacons, clearDominationBeacons
} from "./js/world.js";
import {
  targets, placeTarget, randomArenaPosition, randomTargetHp, randomTargetMotion, randomTargetSize, createPracticeTargets,
  clearPracticeTargets
} from "./js/practice.js";
import { createPlayerModel, EYE_OFFSET, lerpAngle, animateRemotePlayer } from "./js/playerModel.js";
import { findGroundY, collidesAt, collidesWithRamps, findCeilingY, portalAt, climbableAt, pushOutOfSolids, PLAYER_HEIGHT } from "./js/collision.js";
import { showGun, triggerGunFire, updateGunModel, renderWeaponIcons, muzzleWorldPosition } from "./js/weaponModels.js";
import { initMenus, isScreenVisible, setOverlayVisible, showScreen, setPvpError } from "./js/screens.js";
import { connect, disconnect, isConnected, sendMessage, startKeepAlive } from "./js/net.js";
import { finishLoading } from "./js/assets.js";
import {
  showHitMarker, setScopeVisible, setAdsCrosshairVisible, setRedDotVisible, setCrosshairHidden, setCrosshairGap, clearAimUi,
  setDeathOverlay, showBanner, hideBanner, setStatus, renderScoreboard, renderTeamScore, renderHealth, renderWeapon, renderAmmo,
  renderTrainingScore, setRoomCode
} from "./js/hud.js";

// World geometry lives in web/maps (shared with the server). Every map is fetched up front, so a PvP room's
// map can be swapped in synchronously. Aim Training always runs on the arena (map.json).
const mapFiles = {};
let mapId = "arena";
try {
  const index = await (await fetch("maps/index.json")).json();
  for (const entry of index.maps) mapFiles[entry.id] = await (await fetch("maps/" + entry.file)).json();
} catch (e) {
  document.body.textContent = "Failed to load map data.";
  throw e;
}

buildWorld(mapFiles.arena);

// Swaps the built world to another map (no-op if it is already the one built).
function useMap(id) {
  if (!mapFiles[id] || id === mapId) return;
  clearWorld();
  mapId = id;
  buildWorld(mapFiles[id]);
}

// ================================================================
// First-person weapon view-model (parented to the camera, so it stays
// anchored to the screen exactly like a real FPS gun) -- mirrors the
// desktop build's GunModel: idle sway, a walk bob, a recoil kick and a
// muzzle flash on firing. Without this the local player was just a bare
// floating camera with no sense of a body/weapon in their own view.
// ================================================================
let currentWeapon = 1;
let lastShotTime = 0;
let ammo = WEAPONS.map((w) => w.magSize);
let reloading = false;
let reloadEndTime = 0;

function requestReload() {
  if (WEAPONS[currentWeapon].melee) return; // no ammo, nothing to reload
  if (reloading || ammo[currentWeapon] >= WEAPONS[currentWeapon].magSize) return;
  reloading = true;
  aiming = false; // lower the weapon to reload, same as most FPS games
  reloadEndTime = performance.now() + WEAPONS[currentWeapon].reloadMs;
  playReloadSound(currentWeapon);
  updateAmmoHud();
  sendMessage({ type: "reload" });
}




function selectWeapon(idx) {
  if (idx === currentWeapon || idx < 0 || idx >= WEAPONS.length) return;
  currentWeapon = idx;
  showGun(idx);
  reloading = false; // switching holsters any in-progress reload, same as the server
  aiming = false; // re-raise and re-aim fresh each time you switch weapons
  adsBlend = 0; // snap out of any aimed pose/zoom immediately, don't ease out
  clearAimUi(); // force the scope/ADS reticle off the instant you switch away
  updateWeaponHud();
  updateAmmoHud();
  sendMessage({ type: "weapon", id: idx });
}


// ================================================================
// Networking
// ================================================================
const remotePlayers = new Map(); // id -> { group, targetPos, targetYaw, name, kills, alive, team }
let myId = null;
let killLimit = 10;
let myKills = 0;

// Domination (see also hud.js's renderTeamScore/renderZones): "ffa" everywhere outside a Domination
// room, set from welcome.gameMode. myTeam/teamScores/zones are likewise FFA-inert (-1 / zeroed / []).
let pvpMode = "ffa"; // "ffa" | "domination" -- distinct from the local-only gameMode ("pvp"/"training") below
let myTeam = -1;
let teamScores = { teamA: 0, teamB: 0 };
let zones = []; // [{id, owner, progress, contested}] from the last zoneUpdate
const TEAM_COLORS = [
  { armor: 0x3b6fa8, trim: 0x15335c }, // team 0
  { armor: 0xc97a1f, trim: 0x7a4a12 }  // team 1
];
const ZONE_COLORS = [0x3b6fa8, 0xc97a1f]; // same hues as TEAM_COLORS, for the in-world control point discs
const ZONE_NEUTRAL_COLOR = 0x999999;

/** Recolors each control point's beacon (world.js's pad/ring/pylon/pillar/halo) to match the last
 * zoneUpdate -- neutral gray, or its owner's team color, pushed brighter/more opaque while contested
 * so a fight over it reads at a glance, over cover and from across the map. */
function updateZoneMeshes() {
  for (const z of zones) {
    const beacon = dominationZoneMeshes.get(z.id);
    if (!beacon) continue;
    const color = z.owner === 0 || z.owner === 1 ? ZONE_COLORS[z.owner] : ZONE_NEUTRAL_COLOR;
    const contested = !!z.contested;
    beacon.contested = contested; // read by tick()'s per-frame pulse below
    beacon.pad.material.color.setHex(color);
    beacon.pad.material.opacity = contested ? 0.3 : 0.18;
    beacon.ring.material.color.setHex(color);
    beacon.ring.material.opacity = contested ? 1 : 0.8;
    beacon.pylon.material.color.setHex(color);
    beacon.pylon.material.emissive.setHex(color);
    beacon.pylon.material.emissiveIntensity = contested ? 1.2 : 0.6;
    beacon.pillar.material.color.setHex(color);
    beacon.pillar.material.opacity = contested ? 0.3 : 0.14;
    beacon.halo.material.color.setHex(color);
    beacon.halo.material.opacity = contested ? 1 : 0.65;
  }
}

const MAX_HP = 100;
let myHp = MAX_HP;

function ensureRemotePlayer(id, name, team = -1) {
  let rp = remotePlayers.get(id);
  if (!rp) {
    const colors = TEAM_COLORS[team] || {};
    const { group, leftArm, rightArm, leftLeg, rightLeg } = createPlayerModel(colors.armor, colors.trim);
    scene.add(group);
    rp = {
      group, leftArm, rightArm, leftLeg, rightLeg,
      targetPos: new THREE.Vector3(0, 1.7, 0), targetYaw: 0, name: name || ("Player" + id), kills: 0, alive: true,
      team,
      // Locomotion animation (see animateRemotePlayer): a smoothed horizontal speed estimate and
      // yaw turn rate (derived from how fast the eased position/rotation above actually move,
      // since the server only reports position, not velocity), and an accumulating walk-cycle
      // phase that advances with distance covered rather than just ticking at a fixed cadence.
      animSpeed: 0, turnRate: 0, walkPhase: 0,
      lastPos: new THREE.Vector3(0, 1.7, 0), lastYaw: 0
    };
    remotePlayers.set(id, rp);
  }
  if (name) rp.name = name;
  return rp;
}

function removeRemotePlayer(id) {
  const rp = remotePlayers.get(id);
  if (rp) {
    scene.remove(rp.group);
    remotePlayers.delete(id);
  }
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case "correct": {
      console.warn("Server corrected position:", msg.reason);
      if (!isDead) teleportLocalPlayer(msg.pos);
      break;
    }
    case "welcome": {
      useMap(msg.map || "arena");
      myId = msg.id;
      killLimit = msg.killLimit;
      pvpMode = msg.gameMode || "ffa";
      myTeam = typeof msg.team === "number" ? msg.team : -1;
      teamScores = { teamA: 0, teamB: 0 };
      zones = [];
      // Beacons are mode-gated here, not map-gated in world.js -- Arena (the only map with a
      // "domination" section) is also FFA's map, which must never show them.
      clearDominationBeacons();
      if (pvpMode === "domination") buildDominationBeacons(mapFiles[mapId]);
      if (msg.pos) teleportLocalPlayer(msg.pos);
      for (const p of msg.players) {
        const rp = ensureRemotePlayer(p.id, p.name, typeof p.team === "number" ? p.team : -1);
        rp.kills = p.kills;
        rp.targetPos.set(p.pos[0], p.pos[1] - EYE_OFFSET, p.pos[2]);
        rp.group.position.copy(rp.targetPos);
        rp.targetYaw = -p.yaw;
        rp.group.rotation.y = rp.targetYaw;
        rp.lastPos.copy(rp.group.position); // this is a snap, not walking -- don't read it as a burst of speed
      }
      setRoomCode(msg.room);
      setStatus(`Connected as ${playerName || "you"}` + (msg.roomPublic === false ? ` — private room ${msg.room}, share the code` : ""));
      updateHud();
      break;
    }
    case "error": {
      // Couldn't get into the requested room: back to the PvP setup screen with the reason.
      leaveGame({ keepLoadout: true });
      showScreen("pvp");
      setPvpError(msg.reason || "Couldn't join that room");
      if (isLocked()) document.exitPointerLock();
      break;
    }
    case "playerJoined": {
      if (msg.id !== myId) ensureRemotePlayer(msg.id, msg.name, typeof msg.team === "number" ? msg.team : -1);
      updateHud();
      break;
    }
    case "zoneUpdate": {
      zones = msg.zones || [];
      teamScores = msg.scores || teamScores;
      updateZoneMeshes();
      updateHud();
      break;
    }
    case "playerLeft": {
      removeRemotePlayer(msg.id);
      updateHud();
      break;
    }
    case "state": {
      if (msg.id === myId) break;
      const rp = ensureRemotePlayer(msg.id);
      rp.targetPos.set(msg.pos[0], msg.pos[1] - EYE_OFFSET, msg.pos[2]);
      rp.targetYaw = -msg.yaw;
      break;
    }
    case "damage": {
      // Fires on every landed hit, fatal or not -- the shooter always gets
      // a hit marker/tick (matches the CoD-style feedback), independent of
      // whether it happened to be the killing blow.
      if (msg.shooterId === myId) triggerHitFeedback();
      if (msg.victimId === myId) {
        myHp = msg.victimHp;
        updateHealthHud();
      }
      break;
    }
    case "ammo": {
      if (typeof msg.weapon === "number" && typeof msg.ammo === "number") {
        ammo[msg.weapon] = msg.ammo;
        if (msg.weapon === currentWeapon) updateAmmoHud();
      }
      break;
    }
    case "reload": {
      if (typeof msg.weapon === "number" && msg.weapon === currentWeapon) {
        reloading = true;
        reloadEndTime = performance.now() + (msg.durationMs || WEAPONS[currentWeapon].reloadMs);
        updateAmmoHud();
      }
      break;
    }
    case "kill": {
      if (msg.shooterId === myId) {
        myKills = msg.shooterKills;
      } else {
        const shooter = remotePlayers.get(msg.shooterId);
        if (shooter) shooter.kills = msg.shooterKills;
      }
      if (msg.victimId === myId) {
        triggerLocalDeath();
      } else {
        const victim = remotePlayers.get(msg.victimId);
        if (victim) victim.alive = false;
      }
      updateHud();
      break;
    }
    case "respawn": {
      if (msg.id === myId) {
        myHp = msg.hp || MAX_HP;
        reloading = false;
        updateHealthHud();
        updateAmmoHud();
        clearLocalDeath(msg.pos);
      } else {
        const rp = remotePlayers.get(msg.id);
        if (rp) {
          rp.alive = true;
          rp.targetPos.set(msg.pos[0], msg.pos[1] - EYE_OFFSET, msg.pos[2]);
          rp.group.position.copy(rp.targetPos);
          rp.lastPos.copy(rp.group.position); // a respawn snap, not walking -- don't read it as a burst of speed
        }
      }
      break;
    }
    case "teleport": {
      // The server's own authoritative version of a teleport the client already predicted on
      // contact (see portalAt() above). Deliberately its own message rather than piggybacking on
      // "correct" or "respawn" -- this isn't an error correction, and it shouldn't touch hp/death.
      if (msg.id === myId) {
        teleportLocalPlayer(msg.pos);
      } else {
        const rp = remotePlayers.get(msg.id);
        if (rp) {
          rp.targetPos.set(msg.pos[0], msg.pos[1] - EYE_OFFSET, msg.pos[2]);
          rp.group.position.copy(rp.targetPos);
          rp.lastPos.copy(rp.group.position); // a portal snap, not walking -- don't read it as a burst of speed
        }
      }
      break;
    }
    case "matchOver": {
      showMatchBanner(msg);
      break;
    }
    case "matchReset": {
      myKills = 0;
      for (const rp of remotePlayers.values()) rp.kills = 0;
      if (msg.mode === "domination") {
        teamScores = { teamA: 0, teamB: 0 };
        for (const z of zones) { z.owner = -1; z.progress = 0; z.contested = false; }
        updateZoneMeshes();
      }
      updateHud();
      hideBanner();
      break;
    }
    default:
      break;
  }
}

let lastSentState = 0;
function sendStateIfDue(now) {
  if (!isConnected() || isDead) return;
  if (now - lastSentState < 50) return;
  lastSentState = now;
  sendMessage({
    type: "state",
    pos: [camera.position.x, camera.position.y, camera.position.z],
    yaw, pitch
  });
}

// ================================================================
// Input: pointer-lock mouse look + WASD fly movement
// ================================================================
const canvas = renderer.domElement;

let gameMode = null; // "pvp" | "training"
let playerName = ""; // as entered on the PvP setup screen
let primaryWeapon = 1; // the class weapon picked on the loadout screen -- what the knife toggle returns to

const keys = Object.create(null);
window.addEventListener("keydown", (e) => {
  keys[e.code] = true;
  // Weapon choice is locked in on the loadout screen for the rest of
  // this life -- no in-game switching, so the only weapon-related key
  // left once locked in is reload.
  if (isLocked() && !climbing && e.code === "KeyR") requestReload();
});
window.addEventListener("keyup", (e) => { keys[e.code] = false; });

// Knife toggle: the one exception to "loadout is locked in" -- the knife
// is a secondary available to every class, freely swappable against
// whichever primary was actually picked. Only two slots exist, so any
// scroll direction just flips between them.
canvas.addEventListener("wheel", (e) => {
  if (!isLocked() || isDead || climbing) return;
  e.preventDefault();
  selectWeapon(currentWeapon === KNIFE_INDEX ? primaryWeapon : KNIFE_INDEX);
}, { passive: false });

let yaw = -Math.PI / 2;
let pitch = 0;
const MOUSE_SENSITIVITY = 0.0022;
// Caps how far a single mousemove event can turn the camera. Browsers occasionally report one
// mousemove with a huge movementX/Y -- either a coalesced backlog of real samples dumped at once
// after the main thread stalls (a GC pause or a long frame -- exactly what the lag reports describe),
// or a stale-cursor artifact some browsers produce on the very first sample after a pointer lock is
// (re)acquired. Either way the result is the same: the view snaps to a wild, unintended direction --
// "drawn to the skybox" -- for a single frame. Clamping the raw delta before it ever reaches
// yaw/pitch bounds the worst case to a fast-but-sane turn, without touching how normal mouse input
// (including a deliberate fast flick, which single events rarely exceed) feels.
const MAX_MOUSE_DELTA_PX = 150;
// The very first mousemove after each pointer-lock acquisition is skipped outright (see above) --
// set whenever isLocked() flips true, cleared by the first mousemove that actually arrives.
let justLocked = false;
// mousemove only ACCUMULATES into these -- it never writes yaw/pitch directly. tick() drains them
// once per rendered frame (see its top). This matters because the per-event clamp above only
// bounds any ONE event's contribution; it does nothing about several already-clamped events
// queuing up and all firing back-to-back between two animation frames (exactly what a main-thread
// stall produces: the backlog drains as a burst of individual events once the thread is free
// again, each one legitimately sized but arriving many-at-once). Applying each straight to
// yaw/pitch as it arrived let that burst sum to a huge total rotation within a single frame even
// though no individual event ever exceeded MAX_MOUSE_DELTA_PX -- which is exactly the "sprint into
// a wall while turning" repro: the extra collision-resolution work that frame is enough of a stall
// to produce such a burst. Draining the accumulator once per frame, with its own total clamp,
// bounds the whole frame's rotation the same way the per-event clamp was meant to, regardless of
// how many events contributed to it.
let pendingDX = 0, pendingDY = 0;
const MOVE_SPEED = 6.0;
const DEFAULT_SPRINT_MULT = 1.6; // fallback; each weapon sets its own sprintMult (see weapons.js)
let started = false;
let isDead = false;

// Jump/gravity -- replaces the old free-fly Space (rise) / Shift (descend).
// Ground height is no longer a fixed constant: a downward raycast against
// `collidables` each frame finds whatever surface is actually beneath the
// player, so standing on a cover wall or a building floor works the same
// as standing on the ground plane.
const EYE_HEIGHT = 1.7;
const WORLD_EDGE = 29.5; // the ground plane is 60 wide; stay a little inside its edge
const VOID_Y = -15;      // below this the player has fallen out of the world
const JUMP_SPEED = 7.0;
const GRAVITY = 18.0;
// A single frame's horizontal travel (sprinting, at a low frame rate -- dt is capped at 0.1s below,
// and the heaviest weapon/sprint combo covers just over 1m at that cap) can be close to the length
// of one arena spiral-staircase segment, which would let a single frame's position update land
// clean on the far side of a seam's RAMP_SEAM_PAD margin in one jump -- a discrete step the fixed
// padding was never sized for (see collision.js). Capping each physics step to this many meters of
// travel and sub-stepping the rest keeps every single collision/ground check within the range that
// margin actually covers, at any frame rate. Pure safety net: at a normal frame rate this is always
// far more than one frame's movement, so it changes nothing about normal movement feel/speed.
const MAX_SUBSTEP_DISTANCE = 0.2;
let verticalVelocity = 0;
let grounded = true;

// Safety net: a "prevent entry" collision system has no answer for
// actually ending up embedded in solid geometry, however that happens --
// every further move attempt also reads as "colliding" from in there,
// since you're already inside something, so without this a single edge
// case anywhere in the collision math means being stuck forever. Each
// frame, if the player's current spot doesn't collide, it's remembered;
// if it ever does, they're snapped back to the last spot that was fine.
let lastSafeX = 0, lastSafeY = 1.7, lastSafeZ = 8;


function isLocked() {
  return document.pointerLockElement === canvas;
}

function lockPointer() {
  // requestPointerLock() returns a promise in newer browsers; a refused lock
  // (e.g. Esc pressed too fast) is harmless, so don't let it surface as an unhandled rejection.
  Promise.resolve(canvas.requestPointerLock()).catch(() => {});
}

initMenus({
  onLoadoutChosen(idx) {
    primaryWeapon = idx;
    selectWeapon(idx); // no-op if it's already equipped (e.g. the default rifle)
  },
  onStartPvp(name, room) {
    if (!started) {
      started = true;
      gameMode = "pvp";
      playerName = name;
      setStatus("Connecting2026");
      connect(name, room, handleServerMessage, setStatus);
      document.getElementById("hud").hidden = false;
      document.getElementById("healthPanel").hidden = false;
      resumeAudio();
    }
    lockPointer();
  },
  onStartTraining() {
    if (!started) {
      started = true;
      gameMode = "training";
      // No connect() call at all -- Aim Training never opens a WebSocket,
      // so there is no way for another player to ever appear here.
      useMap("arena");
      createPracticeTargets();
      document.getElementById("trainingHud").hidden = false;
      resumeAudio();
    }
    lockPointer();
  },
  onResume() {
    lockPointer();
  },
  onLeave() {
    leaveGame();
  }
});

startKeepAlive();

document.addEventListener("pointerlockchange", () => {
  if (isLocked() && !started) { // a join failed while the lock request was still in flight
    document.exitPointerLock();
    return;
  }
  setOverlayVisible(!isLocked());
  if (isLocked()) {
    justLocked = true; // see MAX_MOUSE_DELTA_PX's comment -- discard this acquisition's first sample
  } else {
    // Drop anything accumulated but not yet drained by tick() -- otherwise it would survive the
    // unlock and get applied as a sudden rotation on the next lock's first processed frame.
    pendingDX = 0;
    pendingDY = 0;
    mouseHeld = false;
    // tick() keeps running (and re-deriving `aiming`) even while unlocked, so the held
    // flag itself has to be cleared here too, or re-locking would resume ADS on its own.
    rightMouseHeld = false;
    aiming = false;
    // Losing the pointer mid-game (Esc) opens the pause menu: resume, or leave for mode select.
    if (started) showScreen("pause");
  }
});

// Leaves the current game entirely -- disconnects from the match, tears down
// its world state, and returns to mode select so a different mode/class can
// be chosen without reloading the page.
function leaveGame({ keepLoadout = false } = {}) {
  disconnect();
  useMap("arena");
  clearDominationBeacons(); // no-op if the match we're leaving wasn't Domination
  setRoomCode(null);
  for (const id of [...remotePlayers.keys()]) removeRemotePlayer(id);
  clearPracticeTargets();
  for (const k of Object.keys(keys)) keys[k] = false;

  started = false;
  gameMode = null;
  playerName = "";
  myId = null;
  killLimit = 10;
  myKills = 0;
  pvpMode = "ffa";
  myTeam = -1;
  teamScores = { teamA: 0, teamB: 0 };
  zones = [];
  myHp = MAX_HP;
  isDead = false;
  score = 0;
  mouseHeld = false;
  rightMouseHeld = false;
  aiming = false;
  climbing = false;
  adsBlend = 0;
  camera.fov = BASE_FOV;
  camera.updateProjectionMatrix();

  // back to the default loadout, full magazines
  ammo = WEAPONS.map((w) => w.magSize);
  reloading = false;
  if (!keepLoadout) primaryWeapon = 1;
  currentWeapon = primaryWeapon;
  showGun(currentWeapon);

  yaw = -Math.PI / 2;
  pitch = 0;
  pendingDX = 0;
  pendingDY = 0;
  teleportLocalPlayer([0, EYE_HEIGHT, 8]);

  for (const id of ["hud", "trainingHud", "healthPanel"]) document.getElementById(id).hidden = true;
  renderTrainingScore(0);
  renderScoreboard({ myKills: 0, killLimit: 10, playerCount: 1, rows: [] });
  setStatus("");
  hideBanner();
  setDeathOverlay(false);
  clearAimUi();
  updateWeaponHud();
  updateAmmoHud();
  updateHealthHud();

  if (!keepLoadout) showScreen("mode");
  setOverlayVisible(true);
}

document.addEventListener("mousemove", (e) => {
  if (!isLocked()) return;
  if (justLocked) {
    // Discard this one sample (see MAX_MOUSE_DELTA_PX's comment) rather than clamp it -- a stale
    // first-sample artifact is still bogus even clamped, and a real flick starting the instant you
    // lock is rare enough that losing one sample's worth of turn is unnoticeable.
    justLocked = false;
    return;
  }
  // Only accumulate here -- tick() applies this to yaw/pitch (with its own per-frame clamp) once
  // per rendered frame. See pendingDX's declaration for why a per-event clamp alone isn't enough.
  pendingDX += Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, e.movementX));
  pendingDY += Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, e.movementY));
});

// Reused instead of allocating a fresh Vector3 on every call -- getForward() runs every single
// frame from tick()'s hot path (plus once per shot/melee swing), and every caller here only ever
// reads the result immediately (passed straight into applySpread/raycaster.set, or just its x/y/z
// read for this frame's movement/look-at math) rather than holding onto it past that, so a shared
// scratch vector is safe and cuts one of the GC-pressure sources real-hardware profiling flagged.
const _forwardScratch = new THREE.Vector3();
// Same reuse-not-reallocate reasoning as _forwardScratch, for the flatForward/right pair tick()
// rebuilds every frame to turn look direction + WASD into a ground-plane movement vector.
const _flatForwardScratch = new THREE.Vector3();
const _rightScratch = new THREE.Vector3();
const WORLD_UP = new THREE.Vector3(0, 1, 0); // never mutated -- a true shared constant, not scratch
function getForward() {
  return _forwardScratch.set(
    Math.cos(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    Math.sin(yaw) * Math.cos(pitch)
  ).normalize();
}

let mouseHeld = false;
// Right mouse button, as last reported by a real mousedown/mouseup -- `aiming` (below) is derived
// from this every frame instead of being set directly by those events, so it can also react to
// things that change mid-hold without a new click, like a reload finishing while RMB is still down.
let rightMouseHeld = false;
let aiming = false;
let adsBlend = 0; // 0 = hip-fire, 1 = fully aimed -- smoothed each frame in tick()

// ---- climbing ----
// Pressing Space within reach of a climbable box (and below its top -- see climbableAt()) starts a
// short, scripted rise onto it instead of a normal jump: WASD/jump/shooting are suppressed and the
// camera eases from its current spot to standing on top over the box's own duration (shorter boxes
// climb faster). This is a local prediction -- in PvP the server runs the same check independently
// and its own "teleport" message (the same one the portal uses) is what actually lands everyone.
let climbing = false;
const climbStart = new THREE.Vector3();
const climbTarget = new THREE.Vector3();
let climbElapsedMs = 0;
let climbDurationMs = 0;

function startClimb(box) {
  climbing = true;
  climbStart.copy(camera.position);
  climbTarget.set(box.centerX, box.topY + EYE_HEIGHT, box.centerZ);
  climbElapsedMs = 0;
  climbDurationMs = box.durationMs;
  verticalVelocity = 0;
  grounded = false;
  sendMessage({ type: "climb" }); // no-op outside PvP; the server runs its own check off its own position
}

// Smoothstep ease (slow -> fast -> slow) so the rise reads as a deliberate pull-up, not a linear slide.
function advanceClimb(dtMs) {
  climbElapsedMs += dtMs;
  const t = Math.min(1, climbElapsedMs / climbDurationMs);
  const eased = t * t * (3 - 2 * t);
  camera.position.lerpVectors(climbStart, climbTarget, eased);
  if (t >= 1) {
    climbing = false;
    lastSafeX = camera.position.x;
    lastSafeY = camera.position.y;
    lastSafeZ = camera.position.z;
    verticalVelocity = 0;
    grounded = true;
  }
}

// Right-click would otherwise open the browser's context menu, which
// would both break aiming and leave pointer lock in a weird state.
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener("mousedown", (e) => {
  if (!isLocked() || isDead || climbing) return;
  if (e.button === 0) {
    mouseHeld = true;
    shoot();
  } else if (e.button === 2) {
    rightMouseHeld = true;
  }
});
window.addEventListener("mouseup", (e) => {
  if (e.button === 0) mouseHeld = false;
  else if (e.button === 2) rightMouseHeld = false;
});

// ================================================================
// Shooting: local raycast against practice-bot targets, plus a
// networked "shoot" message the server resolves authoritatively
// against other players' positions.
// ================================================================
const raycaster = new THREE.Raycaster();
let score = 0;

// Converts an angular spread (degrees, half-angle of the cone) into an
// on-screen pixel radius, using the actual camera FOV and viewport
// height -- the same relationship a perspective projection uses to map
// angles to screen space. This has to match applySpread()'s real math,
// or the crosshair is just decoration: a target that visually "fills
// the gap" needs to actually have good hit odds, which only holds if
// the gap's pixel size is derived from the same angle, not an arbitrary
// constant. (Uses BASE_FOV rather than the live camera.fov since the
// hip-fire crosshair is only ever shown while not aiming, i.e. at
// BASE_FOV; this technically only accounts for vertical FOV, treating
// the gap as if uniform in both axes, which is a small approximation
// on a non-square/widescreen viewport but far closer to reality than a
// flat constant.)
function spreadDegreesToPixels(spreadDegrees) {
  const halfFovRad = THREE.MathUtils.degToRad(BASE_FOV / 2);
  const spreadRad = THREE.MathUtils.degToRad(spreadDegrees);
  return (Math.tan(spreadRad) / Math.tan(halfFovRad)) * (window.innerHeight / 2);
}

// Perturbs a direction within a random cone (uniform over the cone's
// area, so hits cluster naturally toward center rather than piling up
// at the edge) -- the small-angle tangent-plane approximation used here
// is the standard, cheap way games do weapon spread/bloom.
function applySpread(dir, spreadDegrees) {
  if (spreadDegrees <= 0) return dir;
  const maxRad = THREE.MathUtils.degToRad(spreadDegrees);
  const r = maxRad * Math.sqrt(Math.random());
  const phi = Math.random() * Math.PI * 2;
  const upHint = Math.abs(dir.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const right = new THREE.Vector3().crossVectors(dir, upHint).normalize();
  const up = new THREE.Vector3().crossVectors(right, dir).normalize();
  return new THREE.Vector3()
    .copy(dir)
    .addScaledVector(right, r * Math.cos(phi))
    .addScaledVector(up, r * Math.sin(phi))
    .normalize();
}

// Shared by shoot() and meleeAttack(): applies damage to whichever local
// practice-bot target the ray actually reached first (nothing behind an
// obstacle counts), and respawns/glows it the same way either weapon type.
function resolveTargetHit(hits, obstacleDist) {
  if (hits.length === 0 || hits[0].distance >= obstacleDist) return;
  const hitMesh = hits[0].object;
  const target = targets.find((t) => t.mesh === hitMesh);
  target.hp -= WEAPONS[currentWeapon].damage;
  triggerHitFeedback();

  if (target.hp <= 0) {
    // Size is baked into the geometry (and the hazard texture's tiling
    // scales with it), so a fresh size means a fresh mesh rather than
    // mutating the old one in place.
    scene.remove(target.mesh);
    target.mesh.geometry.dispose();
    if (target.mesh.material.map) target.mesh.material.map.dispose();
    target.mesh.material.dispose();

    const size = randomTargetSize();
    const motion = randomTargetMotion();
    const [x, y, z] = placeTarget(size, motion);
    target.mesh = addBox([x, y, z], [size, size, size], 0xffffff, hazardTexture, 1.2);
    target.size = size;
    target.home.set(x, y, z);
    target.motion = motion;
    target.age = 0;
    target.maxHp = randomTargetHp();
    target.hp = target.maxHp;
    target.flashUntil = 0;
    score++;
    renderTrainingScore(score);
  } else {
    // Briefly glow so a hit that didn't destroy the block still reads
    // as "damaged" rather than looking like nothing happened.
    target.mesh.material.emissive.setHex(0x554400);
    target.flashUntil = performance.now() + 120;
  }
}

function shoot() {
  if (climbing) return;
  if (WEAPONS[currentWeapon].melee) {
    meleeAttack();
    return;
  }
  if (reloading) return;
  if (ammo[currentWeapon] <= 0) {
    requestReload(); // out of ammo -- reload automatically
    return;
  }

  const now = performance.now();
  if (now - lastShotTime < WEAPONS[currentWeapon].cooldown) return;
  lastShotTime = now;

  ammo[currentWeapon]--;
  updateAmmoHud();

  triggerGunFire();
  playGunshot(currentWeapon);

  const aimDir = getForward();
  const weaponSpec = WEAPONS[currentWeapon];
  const spreadDegrees = weaponSpec.hipSpread + (weaponSpec.adsSpread - weaponSpec.hipSpread) * adsBlend;
  const forward = applySpread(aimDir, spreadDegrees);
  raycaster.set(camera.position, forward);

  // Walls, the building, ramps, trees, and rocks all block gunfire --
  // find the nearest one along this shot's path first, then only count
  // a target hit if it's actually closer than whatever's in the way.
  const obstacleHits = raycaster.intersectObjects(bulletBlockers, true);
  const obstacleDist = obstacleHits.length > 0 ? obstacleHits[0].distance : Infinity;

  const targetHits = raycaster.intersectObjects(targets.map((t) => t.mesh));
  resolveTargetHit(targetHits, obstacleDist);

  // Tracer + impact VFX are purely cosmetic -- hit detection above already happened without them.
  const targetDist = targetHits.length > 0 ? targetHits[0].distance : Infinity;
  const hitDist = Math.min(obstacleDist, targetDist);
  const muzzlePos = muzzleWorldPosition(currentWeapon);
  const tracerEnd = Number.isFinite(hitDist)
    ? camera.position.clone().addScaledVector(forward, hitDist)
    : camera.position.clone().addScaledVector(forward, 60);
  spawnTracer(muzzlePos, tracerEnd);
  spawnMuzzleSmoke(muzzlePos);
  if (Number.isFinite(hitDist)) spawnImpactSparks(tracerEnd, forward);

  if (ammo[currentWeapon] <= 0) requestReload();

  if (isConnected() && !isDead) {
    sendMessage({
      type: "shoot",
      origin: [camera.position.x, camera.position.y, camera.position.z],
      dir: [forward.x, forward.y, forward.z]
    });
  }
}

// No ammo, no spread, no ADS -- just a short-range, no-bloom swing. Reuses
// the exact same "shoot" network message as the guns (the server tells
// melee and gunfire apart by the shooter's currently equipped weapon id,
// the same way it already tells the 4 guns apart) and independently caps
// the range server-side so a modified client can't turn this into a
// long-range one-shot.
function meleeAttack() {
  const weaponSpec = WEAPONS[currentWeapon];
  const now = performance.now();
  if (now - lastShotTime < weaponSpec.cooldown) return;
  lastShotTime = now;

  triggerGunFire(); // reuses the guns' forward-punch recoil kick as a stand-in swing motion
  playMeleeSwing();

  const aimDir = getForward();
  raycaster.set(camera.position, aimDir);
  raycaster.far = weaponSpec.meleeRange;

  const obstacleHits = raycaster.intersectObjects(bulletBlockers, true);
  const obstacleDist = obstacleHits.length > 0 ? obstacleHits[0].distance : Infinity;

  const targetHits = raycaster.intersectObjects(targets.map((t) => t.mesh));
  resolveTargetHit(targetHits, obstacleDist);

  // A knife has no muzzle/tracer, but a hit still deserves a little spark at the point of contact.
  const targetDist = targetHits.length > 0 ? targetHits[0].distance : Infinity;
  const hitDist = Math.min(obstacleDist, targetDist);
  if (Number.isFinite(hitDist)) {
    spawnImpactSparks(camera.position.clone().addScaledVector(aimDir, hitDist), aimDir);
  }

  raycaster.far = Infinity; // restore -- shared raycaster, guns need unlimited range

  if (isConnected() && !isDead) {
    sendMessage({
      type: "shoot",
      origin: [camera.position.x, camera.position.y, camera.position.z],
      dir: [aimDir.x, aimDir.y, aimDir.z]
    });
  }
}

// ================================================================
// Hit feedback, death/respawn, match banner, and HUD state -> js/hud.js
// (rendering only; this file owns the state those functions read)
// ================================================================
function triggerHitFeedback() {
  showHitMarker();
}

function triggerLocalDeath() {
  isDead = true;
  climbing = false; // a death cancels a climb in progress -- the respawn teleport is what moves them
  setDeathOverlay(true);
}

function clearLocalDeath(pos) {
  isDead = false;
  // tick()'s mouse-drain block (see pendingDX's declaration) is itself gated on !isDead, so any
  // mouse movement made while dead (still pointer-locked, just not controlling the view) kept
  // accumulating instead of being drained -- without this it would all land as one huge rotation
  // on this first frame back, the exact bug this file's mouse handling is otherwise built to avoid.
  pendingDX = 0;
  pendingDY = 0;
  setDeathOverlay(false);
  if (pos) teleportLocalPlayer(pos);
  verticalVelocity = 0;
  grounded = true;
}

// Server-authoritative repositioning: the server decides spawn points and
// snaps back any move it can't accept (speed, bounds, walking through
// solids), so the local player just goes where it says.
function teleportLocalPlayer(pos) {
  camera.position.set(pos[0], pos[1], pos[2]);
  lastSafeX = pos[0];
  lastSafeY = pos[1];
  lastSafeZ = pos[2];
  verticalVelocity = 0;
  grounded = true;
}

function showMatchBanner(msg) {
  if (msg.mode === "domination") {
    const youWon = msg.winningTeam === myTeam;
    const teamName = msg.winningTeam === 0 ? "Team A" : "Team B";
    const reason = msg.reason === "timeLimit" ? "time limit" : "score limit";
    showBanner(`${youWon ? "YOU WIN" : teamName.toUpperCase() + " WINS"}! (${reason} — ${msg.scores.teamA} to ${msg.scores.teamB})`);
    return;
  }
  const youWon = msg.winnerId === myId;
  showBanner(youWon ? `YOU WIN! (${msg.score} kills)` : `${msg.winnerName} WINS! (${msg.score} kills)`);
}

function updateHud() {
  if (pvpMode === "domination") {
    renderTeamScore({ myTeam, teamScores, zones });
    return;
  }
  const rows = [{ name: "You", kills: myKills }];
  for (const rp of remotePlayers.values()) rows.push({ name: rp.name, kills: rp.kills });
  rows.sort((a, b) => b.kills - a.kills);
  renderScoreboard({ myKills, killLimit, playerCount: remotePlayers.size + 1, rows });
}

function updateHealthHud() {
  renderHealth(myHp, MAX_HP);
}

function updateAmmoHud() {
  renderAmmo(WEAPONS[currentWeapon], ammo[currentWeapon], reloading);
}

function updateWeaponHud() {
  renderWeapon(WEAPONS[currentWeapon]);
}
updateWeaponHud();
updateHealthHud();
updateAmmoHud();

// ================================================================
// Game loop
// ================================================================
let lastTime = performance.now();

// Opt-in diagnostic overlay (?perf): a rolling-average fps/frame-time reading straight from
// whatever real browser/GPU is running it, for checking actual feel on real hardware rather than
// relying on a software-rendered headless proxy, which measured very differently from real feel.
let perfHud = null;
let perfSamples = [];
// Separate from the overall frame time: how much of each frame went to the movement/collision
// code in this file's tick() versus the render (composer.render()) call, so a profiling pass can
// tell "physics-bound" from "GPU/fragment-bound" apart without guessing -- see the two
// performance.now() calls bracketing the physics block and renderFrame() below.
let perfPhysicsSamples = [];
let perfRenderSamples = [];
if (new URLSearchParams(location.search).has("perf")) {
  perfHud = document.createElement("div");
  // top:90px (not 4px) so this never overlaps #hud/#trainingHud/#scoreboard, which all occupy the
  // top-left/top-right corners starting at top:16px -- a prior version of this box sat right on top
  // of "Practice score"/"Kills: n / n" and made both unreadable in screenshots.
  perfHud.style.cssText = "position:fixed;top:90px;left:4px;z-index:99999;background:rgba(0,0,0,0.7);" +
    "color:#0f0;font:12px monospace;padding:4px 6px;pointer-events:none;white-space:pre;";
  document.body.appendChild(perfHud);
  // Exposed for devtools-console profiling (reading renderer.info / toggling things live) -- a
  // screenshot of a console readout is exact; a screenshot of the HUD text is a legible-font
  // headache on small screen crops. Only ever attached behind ?perf.
  window.__diag = { renderer, scene, camera };
  // renderer.info.autoReset defaults to true, which resets the calls/triangles counters at the
  // START of every renderer.render() call -- but composer.render() (see renderFrame() in core.js)
  // makes SEVERAL such calls per frame internally (one per active pass: RenderPass, bloom's blur
  // passes when enabled, OutputPass), each wiping what the previous pass just recorded. Left on,
  // this HUD's calls/tris always just showed OutputPass's own 1-draw-call fullscreen blit --
  // meaningless as a total. Turning autoReset off and resetting it ourselves exactly once per tick
  // (right before composer.render(), below) makes it accumulate across every internal pass instead,
  // so what's read afterward is a genuine whole-frame total.
  renderer.info.autoReset = false;
}

// Opt-in diagnostic hook (?mousediag) for tracking down sudden-camera-snap bugs: exposes the live
// yaw/pitch and this frame's drained mouse delta on window, and warns to the console whenever one
// frame's drained rotation exceeds a sane bound -- the exact signature of the "drawn to the
// skybox" reports (a single frame where yaw/pitch jumps far more than one frame of real mouse
// input ever should). Automated/console-driven, same reasoning as the ?perf hook's window.__diag:
// exact numbers beat eyeballing a screenshot for this.
const MOUSE_DIAG = new URLSearchParams(location.search).has("mousediag");
let mouseDiag = null;
if (MOUSE_DIAG) {
  mouseDiag = { yaw, pitch, lastFrameDX: 0, lastFrameDY: 0, maxFrameRotRad: 0 };
  window.__mouseDiag = mouseDiag;
}

function tick(now) {
  const dt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;

  if (perfHud) {
    perfSamples.push(dt * 1000);
    if (perfSamples.length > 60) perfSamples.shift();
  }

  // Local fallback in case the server's "ammo" completion message is lost
  // or delayed -- keeps the reload timer feeling responsive regardless.
  if (reloading && now >= reloadEndTime) {
    reloading = false;
    ammo[currentWeapon] = WEAPONS[currentWeapon].magSize;
    updateAmmoHud();
  }

  // Recomputed every frame from the held button rather than set only on click/release, so aiming
  // resumes on its own once a reload finishes (or a weapon switch/respawn clears it) while the
  // player is still holding right-click, instead of needing a fresh mousedown to re-engage it.
  aiming = rightMouseHeld && !WEAPONS[currentWeapon].melee && !reloading;

  for (const beam of portalBeams) beam.rotation.y += dt * 0.6;

  // Domination beacons: the pylon's facets catch the light as it spins (faster while contested --
  // a visible "this point is hot" cue on top of updateZoneMeshes()'s color/opacity), and the light
  // pillar breathes between two opacities so a fight over the point reads even at a glance.
  for (const b of dominationBeacons) {
    b.pylon.rotation.y += dt * (b.contested ? 1.6 : 0.5);
    if (b.contested) {
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.006);
      b.pillar.material.opacity = 0.22 + pulse * 0.22;
      b.halo.material.opacity = 0.75 + pulse * 0.25;
    }
  }

  for (const t of targets) {
    if (t.flashUntil && now >= t.flashUntil) {
      t.mesh.material.emissive.setHex(0x000000);
      t.flashUntil = 0;
    }

    t.age += dt;
    const phased = t.age + t.motion.phase;
    const dx = Math.sin(phased * t.motion.horizSpeed) * t.motion.horizRadius;
    const dz = Math.cos(phased * t.motion.horizSpeed * 0.8) * t.motion.horizRadius;
    const dy = Math.sin(phased * t.motion.vertSpeed) * t.motion.vertRadius;
    t.mesh.position.set(t.home.x + dx, Math.max(t.size / 2 + 0.1, t.home.y + dy), t.home.z + dz);
  }

  // Automatic weapons (SMG) keep firing every frame the button is held,
  // gated by shoot()'s own cooldown check -- semi-auto weapons ignore
  // this and only fire once per actual click.
  if (isLocked() && !isDead && !climbing && mouseHeld && WEAPONS[currentWeapon].automatic) {
    shoot();
  }

  const _physStart = perfHud ? performance.now() : 0;
  let moving = false;
  let sprinting = false;
  if (isLocked() && !isDead) {
    // Drain this frame's accumulated mouse input (see pendingDX's declaration) exactly once, with
    // its own total clamp -- bounds the whole frame's rotation regardless of how many individual
    // (already per-event-clamped) mousemove events contributed to it.
    if (pendingDX !== 0 || pendingDY !== 0) {
      const frameDX = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, pendingDX));
      const frameDY = Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, pendingDY));
      // Mouse sensitivity scales down with the current (possibly mid-zoom) FOV, so the same
      // physical mouse movement always turns the camera by the same on-screen angle regardless of
      // zoom level -- without this, the sniper's scope would feel wildly twitchy at 4-5x zoom.
      const sensScale = camera.fov / BASE_FOV;
      const yawDelta = frameDX * MOUSE_SENSITIVITY * sensScale;
      const pitchDelta = frameDY * MOUSE_SENSITIVITY * sensScale;
      yaw += yawDelta;
      pitch -= pitchDelta;
      const limit = Math.PI / 2 - 0.01;
      pitch = Math.max(-limit, Math.min(limit, pitch));
      if (mouseDiag) {
        mouseDiag.yaw = yaw;
        mouseDiag.pitch = pitch;
        mouseDiag.lastFrameDX = pendingDX; // pre-clamp total, so a would-have-been spike still shows
        mouseDiag.lastFrameDY = pendingDY;
        const rot = Math.hypot(yawDelta, pitchDelta);
        if (rot > mouseDiag.maxFrameRotRad) mouseDiag.maxFrameRotRad = rot;
        // A quarter-turn or more applied within one single drained frame is already far beyond any
        // real mouse flick -- exactly the signature a coalesced-event-burst snap would leave.
        if (rot > Math.PI / 2) {
          console.warn(`[mousediag] large single-frame rotation: ${(rot * 180 / Math.PI).toFixed(1)}deg ` +
            `(raw pending px before frame-clamp: ${pendingDX.toFixed(0)}, ${pendingDY.toFixed(0)})`);
        }
      }
      pendingDX = 0;
      pendingDY = 0;
    }

    const forward = getForward();

    if (climbing) {
      advanceClimb(dt * 1000);
    } else {
      const currentFeetY = camera.position.y - EYE_HEIGHT;
      if (collidesAt(camera.position.x, currentFeetY, camera.position.z)) {
        // Usually this is just the body having dropped past the side of the block it walked off:
        // slide out to the nearest clear spot rather than snapping back onto the top.
        const out = pushOutOfSolids(camera.position.x, currentFeetY, camera.position.z);
        if (out && !collidesAt(out.x, currentFeetY, out.z)) {
          camera.position.x = out.x;
          camera.position.z = out.z;
        } else {
          camera.position.set(lastSafeX, lastSafeY, lastSafeZ);
          verticalVelocity = 0;
          grounded = false; // let ground detection sort out standing vs falling next frame
        }
      } else {
        lastSafeX = camera.position.x;
        lastSafeY = camera.position.y;
        lastSafeZ = camera.position.z;
      }

      const flatForward = _flatForwardScratch.set(forward.x, 0, forward.z);
      if (flatForward.lengthSq() > 0.0001) flatForward.normalize();
      const right = _rightScratch.crossVectors(flatForward, WORLD_UP);

      // Aiming and sprinting are mutually exclusive -- aiming always wins
      // (you can't sprint while looking down sights, standard FPS
      // convention), matching how requestReload()/selectWeapon() already
      // cancel aiming rather than letting states stack unpredictably.
      sprinting = !aiming && (keys["ShiftLeft"] || keys["ShiftRight"]);
      let speedMult = 1;
      if (aiming && WEAPONS[currentWeapon].adsMoveMult != null) {
        speedMult = WEAPONS[currentWeapon].adsMoveMult;
      } else if (sprinting) {
        speedMult = WEAPONS[currentWeapon].sprintMult || DEFAULT_SPRINT_MULT;
      }
      const velocity = MOVE_SPEED * speedMult * dt;
      moving = keys["KeyW"] || keys["KeyS"] || keys["KeyD"] || keys["KeyA"];

      let moveX = 0, moveZ = 0;
      if (keys["KeyW"]) { moveX += flatForward.x * velocity; moveZ += flatForward.z * velocity; }
      if (keys["KeyS"]) { moveX -= flatForward.x * velocity; moveZ -= flatForward.z * velocity; }
      if (keys["KeyD"]) { moveX += right.x * velocity; moveZ += right.z * velocity; }
      if (keys["KeyA"]) { moveX -= right.x * velocity; moveZ -= right.z * velocity; }

      // Split this frame's horizontal movement -- and the jump/gravity/ground-snap paired with it
      // below -- into several smaller steps when it covers a lot of ground in one go (see
      // MAX_SUBSTEP_DISTANCE). Each step is byte-for-byte the same physics as a single full-size
      // step, just over a smaller slice of dt and distance, so it sums to exactly the same total
      // movement either way -- at a normal frame rate one step is already well under the cap, so
      // steps is always 1 and nothing about normal movement feel/speed changes.
      const moveDist = Math.hypot(moveX, moveZ);
      const steps = Math.max(1, Math.ceil(moveDist / MAX_SUBSTEP_DISTANCE));
      const stepMoveX = moveX / steps, stepMoveZ = moveZ / steps, subDt = dt / steps;

      for (let step = 0; step < steps; step++) {
        // Resolve X and Z separately (not as one combined step) so walking
        // diagonally into a wall slides you along it instead of just
        // stopping dead -- whichever axis isn't blocked still moves.
        const feetYForXZ = camera.position.y - EYE_HEIGHT;
        if (stepMoveX !== 0 && !collidesAt(camera.position.x + stepMoveX, feetYForXZ, camera.position.z)) {
          camera.position.x += stepMoveX;
        }
        if (stepMoveZ !== 0 && !collidesAt(camera.position.x, feetYForXZ, camera.position.z + stepMoveZ)) {
          camera.position.z += stepMoveZ;
        }

        // Space either climbs (within reach of a climbable box, and not already on top of it) or,
        // failing that, does a normal jump.
        const climbable = keys["Space"] ? climbableAt(camera.position.x, camera.position.y, camera.position.z) : null;
        if (climbable) {
          startClimb(climbable);
          break; // climbing takes over position for the rest of this frame (and beyond) -- no more steps
        }

        if (keys["Space"] && grounded) {
          verticalVelocity = JUMP_SPEED;
          grounded = false;
        }
        verticalVelocity -= GRAVITY * subDt;

        const feetY = camera.position.y - EYE_HEIGHT;
        const proposedFeetY = feetY + verticalVelocity * subDt;

        if (verticalVelocity > 0) {
          const headY = feetY + PLAYER_HEIGHT;
          const proposedHeadY = proposedFeetY + PLAYER_HEIGHT;
          let ceilingY = findCeilingY(camera.position.x, camera.position.z, headY, proposedHeadY);
          // Ramps aren't in solidBoxes (see collidesWithRamps' comment), so
          // findCeilingY alone can't see them -- without this, jumping into
          // the underside of a ramp (e.g. under the spiral) went completely
          // unchecked and could clip the player up into its solid interior.
          if (ceilingY === null && collidesWithRamps(camera.position.x, proposedFeetY, proposedHeadY, camera.position.z)) {
            ceilingY = headY; // block the ascent right where it is this step
          }
          if (ceilingY !== null) {
            camera.position.y = ceilingY - PLAYER_HEIGHT + EYE_HEIGHT;
            verticalVelocity = 0;
          } else {
            camera.position.y = proposedFeetY + EYE_HEIGHT;
          }
          grounded = false;
        } else {
          const fallDistance = Math.max(0, feetY - proposedFeetY);
          const surfaceY = findGroundY(camera.position.x, camera.position.z, feetY, fallDistance);
          if (surfaceY !== null) {
            camera.position.y = surfaceY + EYE_HEIGHT;
            verticalVelocity = 0;
            grounded = true;
          } else {
            camera.position.y = proposedFeetY + EYE_HEIGHT;
            grounded = false;
          }
        }

        // No input needed -- touching a portal teleports on contact. In PvP this is only a
        // prediction: the server makes the same check against its own position and is what
        // actually moves the player for everyone else (see the "teleport" server message below).
        const enteredPortal = portalAt(camera.position.x, camera.position.y, camera.position.z);
        if (enteredPortal) {
          teleportLocalPlayer(enteredPortal.to);
          break; // position just moved elsewhere entirely -- further steps from the old spot make no sense
        }
      }
    }

    // The ground ends at +-30 and nothing below it: without these, walking off the edge
    // falls forever. Keep the player on the ground, and if they somehow end up below the
    // world, put them back at their last safe spot.
    camera.position.x = Math.max(-WORLD_EDGE, Math.min(WORLD_EDGE, camera.position.x));
    camera.position.z = Math.max(-WORLD_EDGE, Math.min(WORLD_EDGE, camera.position.z));
    if (camera.position.y < VOID_Y) teleportLocalPlayer([lastSafeX, lastSafeY, lastSafeZ]);

    camera.lookAt(
      camera.position.x + forward.x,
      camera.position.y + forward.y,
      camera.position.z + forward.z
    );
  }
  if (perfHud) {
    perfPhysicsSamples.push(performance.now() - _physStart);
    if (perfPhysicsSamples.length > 60) perfPhysicsSamples.shift();
  }

  // Smoothly zoom the camera toward the equipped weapon's ADS FOV while
  // aiming (and back to normal when not) -- each weapon transitions at
  // its own speed via adsSpeed, so a pistol snaps up quick while the
  // sniper's scope raise feels a bit more deliberate.
  const activeWeapon = WEAPONS[currentWeapon];
  const targetFov = (aiming && isLocked() && !isDead) ? activeWeapon.adsFov : BASE_FOV;
  camera.fov += (targetFov - camera.fov) * Math.min(1, dt * (activeWeapon.adsSpeed || 10));
  camera.updateProjectionMatrix();

  const targetAdsBlend = (aiming && isLocked() && !isDead) ? 1 : 0;
  adsBlend += (targetAdsBlend - adsBlend) * Math.min(1, dt * (activeWeapon.adsSpeed || 10));

  // The sniper's circular scope overlay only kicks in once mostly zoomed
  // in -- fully hides the regular crosshair while any weapon is aimed,
  // matching how ADS/iron-sights normally replace the floating reticle.
  // !! matters here: activeWeapon.scope is `undefined` (not `false`) for
  // every weapon except the sniper, so without coercing to a real
  // boolean, `undefined && ...` short-circuits to `undefined` -- and
  // passing `undefined` as classList.toggle's second argument is
  // ambiguous enough (across engines) to behave as "no force given, just
  // flip the current class" instead of "force it off". That produced
  // exactly this bug: every non-sniper weapon flickering the class on
  // and off every frame, while the sniper (a real `true`/`false`) never
  // hit the ambiguity at all.
  const scopedIn = !!(activeWeapon.scope && adsBlend > 0.85);
  setScopeVisible(scopedIn);
  // Pistol/rifle/SMG get a tighter precision reticle once mostly raised
  // into their ADS pose; the sniper uses its scope overlay instead, so
  // it's deliberately excluded here.
  const showAdsCrosshair = !!(aiming && !activeWeapon.scope && !activeWeapon.redDot && adsBlend > 0.4);
  setAdsCrosshairVisible(showAdsCrosshair);
  // The rifle's red-dot sight replaces the ADS crosshair with a red dot at the center.
  setRedDotVisible(!!(aiming && activeWeapon.redDot && adsBlend > 0.4));
  setCrosshairHidden(aiming);
  // Visualizes the current weapon's hip-fire bloom -- wider gap = less
  // accurate. Only actually visible while not aiming (the crosshair
  // hides instantly otherwise), so this doesn't need to track adsBlend.
  // spreadDegreesToPixels() is the SAME angle->pixel conversion used by
  // shot spread itself, so this is an honest picture: a target that
  // visually fills this gap genuinely has good hit odds, not just a
  // vaguely-proportional decoration.
  setCrosshairGap(spreadDegreesToPixels(activeWeapon.hipSpread || 0));

  updateGunModel(currentWeapon, dt, moving, adsBlend, sprinting, reloading, climbing);
  updateVfx(dt);
  sendStateIfDue(now);

  // Remote players' rendered position/yaw ease toward the latest server-reported target rather
  // than snapping to it every ~50ms state update -- but a bare per-FRAME lerp factor (as this was)
  // is frame-rate dependent: at low fps each frame's gap-closing step covers much more wall-clock
  // time than at high fps, so the SAME real-time interval closes a different fraction of the gap
  // depending on frame rate -- e.g. at 30fps each frame only closes to 0.25, same as at 144fps,
  // so over the same 1/30s a 30fps client has eased noticeably less of the way than a 144fps one
  // would across the same real time. That reads as remote players moving less smoothly (jankier)
  // at lower frame rates even though the network data behind them is identical. Converting the
  // constant factor into an exponential decay normalized by dt keeps the same feel this was tuned
  // at (0.25 per 1/60s frame) but makes the convergence rate frame-rate independent.
  const remoteSmooth = 1 - Math.pow(1 - 0.25, dt * 60);
  for (const rp of remotePlayers.values()) {
    rp.group.position.lerp(rp.targetPos, remoteSmooth);
    rp.group.rotation.y = lerpAngle(rp.group.rotation.y, rp.targetYaw, remoteSmooth);
    animateRemotePlayer(rp, dt);
  }

  renderWeaponIcons(dt, isScreenVisible("loadout"));
  if (perfHud) renderer.info.reset(); // see the autoReset=false comment above
  const _renderStart = perfHud ? performance.now() : 0;
  renderFrame();
  if (perfHud) {
    perfRenderSamples.push(performance.now() - _renderStart);
    if (perfRenderSamples.length > 60) perfRenderSamples.shift();
    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
    const avgMs = avg(perfSamples);
    const avgPhys = avg(perfPhysicsSamples);
    const avgRender = avg(perfRenderSamples);
    const fps = 1000 / avgMs;
    const calls = renderer.info.render.calls;
    const tris = renderer.info.render.triangles;
    perfHud.textContent = `fps: ${fps.toFixed(0)}\nms:  ${avgMs.toFixed(1)} (phys ${avgPhys.toFixed(1)} / render ${avgRender.toFixed(1)})\ncalls: ${calls}\ntris:  ${tris}`;
    // Exact numbers for automated/console-driven profiling (e.g. via CDP Runtime.evaluate) --
    // reading this is immune to screenshot/OCR legibility issues and overlapping windows, unlike
    // the HUD text above, which is just the human-readable form of the same numbers.
    window.__diag.stats = { fps, avgMs, avgPhys, avgRender, calls, tris };
  }
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);
finishLoading();

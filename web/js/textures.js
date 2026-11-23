import * as THREE from "three";
import { renderer } from "./core.js";
// Procedural canvas textures (no image assets) shared across the world, targets, player models and guns.
// Procedural textures (canvas-painted, no image assets) shared across
// walls, targets, terrain, player models, and the gun -- each is
// generated once and reused via tiledClone() with per-object repeat
// counts, mirroring the desktop build's "one texture, many tints"
// approach.
// ================================================================
export function makeCanvasTexture(size, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext("2d"), size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  // Gun skins (and the other procedural surfaces sharing this helper) are seen at grazing angles
  // in first person, so filter them anisotropically like the photo PBR terrain sets.
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

export function tiledClone(baseTexture, repeatX, repeatY) {
  const tex = baseTexture.clone();
  tex.needsUpdate = true;
  tex.repeat.set(repeatX, repeatY);
  return tex;
}

// Shared brushed-gunmetal panel texture: the player/enemy armor plating and the knife's PBR skin
// (see playerModel.js and weaponModels.js's createGunModel() fallback mats). Built the same
// color+height -> normal/ARM way as the rifle/SMG skins (buildSkinMaps, defined below); bumped from
// 256 to 512 (less screen-dominant than the in-hand gun, so a smaller bump is proportionate) and
// mirrored in WorldTextures.paintMetalColor/paintMetalHeight on desktop.
const METAL_SIZE = 512;

function paintMetalColor(ctx, size) {
  ctx.fillStyle = "#aab0bb";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * size, y = Math.random() * size;
    const a = Math.random() * 0.06;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`;
    ctx.fillRect(x, y, 2, 2);
  }
  const tile = size / 4;
  ctx.strokeStyle = "rgba(30,30,35,0.35)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= size; x += tile) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
  }
  for (let y = 0; y <= size; y += tile) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
  }
  ctx.fillStyle = "rgba(230,230,235,0.9)";
  for (let x = 0; x <= size; x += tile) {
    for (let y = 0; y <= size; y += tile) {
      ctx.beginPath(); ctx.arc(x + 6, y + 6, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + tile - 6, y + 6, 2.5, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function paintMetalHeight(ctx, size) {
  ctx.fillStyle = "rgb(128,128,128)";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    const v = 128 + Math.round((Math.random() - 0.5) * 10);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 2, 2);
  }
  const tile = size / 4;
  ctx.strokeStyle = "rgb(90,90,90)"; // seam groove, recessed
  ctx.lineWidth = 2;
  for (let x = 0; x <= size; x += tile) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
  }
  for (let y = 0; y <= size; y += tile) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
  }
  ctx.fillStyle = "rgb(190,190,190)"; // rivet heads, raised
  for (let x = 0; x <= size; x += tile) {
    for (let y = 0; y <= size; y += tile) {
      ctx.beginPath(); ctx.arc(x + 6, y + 6, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + tile - 6, y + 6, 2.5, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function makeRockTexture() {
  return makeCanvasTexture(256, (ctx, size) => {
    ctx.fillStyle = "#9a9a92";
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 3500; i++) {
      const x = Math.random() * size, y = Math.random() * size;
      const a = Math.random() * 0.18;
      ctx.fillStyle = Math.random() < 0.5 ? `rgba(35,32,28,${a})` : `rgba(215,210,198,${a})`;
      const r = 1 + Math.random() * 3;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = "rgba(30,28,24,0.35)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 24; i++) {
      const x = Math.random() * size, y = Math.random() * size;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (Math.random() - 0.5) * 50, y + (Math.random() - 0.5) * 50);
      ctx.stroke();
    }
  });
}

function makeBarkTexture() {
  return makeCanvasTexture(128, (ctx, size) => {
    ctx.fillStyle = "#4a3020";
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 3) {
      const shade = Math.random() * 35;
      ctx.fillStyle = `rgba(${40 + shade},${24 + shade * 0.6},${12 + shade * 0.3},${0.35 + Math.random() * 0.35})`;
      ctx.fillRect(x, 0, 2, size);
    }
  });
}

function makeFoliageTexture() {
  return makeCanvasTexture(128, (ctx, size) => {
    ctx.fillStyle = "#356b35";
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 1200; i++) {
      const x = Math.random() * size, y = Math.random() * size;
      const a = Math.random() * 0.35;
      ctx.fillStyle = Math.random() < 0.5 ? `rgba(15,45,15,${a})` : `rgba(95,155,75,${a})`;
      ctx.fillRect(x, y, 3, 3);
    }
  });
}

function makeHazardTexture() {
  return makeCanvasTexture(128, (ctx, size) => {
    ctx.fillStyle = "#c81e1e";
    ctx.fillRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(Math.PI / 4);
    ctx.translate(-size, -size);
    ctx.fillStyle = "#1a1a1a";
    const stripeW = size / 5;
    for (let x = 0; x < size * 3; x += stripeW * 2) {
      ctx.fillRect(x, 0, stripeW, size * 2);
    }
    ctx.restore();
  });
}

const metalMaps = buildSkinMaps(METAL_SIZE, paintMetalColor, paintMetalHeight, 0.5);
export const metalTexture = metalMaps.map;
export const metalNormal = metalMaps.normalMap;
export const metalArm = metalMaps.armMap;
export const rockTexture = makeRockTexture();
export const barkTexture = makeBarkTexture();
export const foliageTexture = makeFoliageTexture();
export const hazardTexture = makeHazardTexture();

// ---- shared height-field -> normal/ARM derivation for the procedural gun skins ----
// The gun skins used to be flat-shaded canvas textures (MeshLambertMaterial, color only). To bring
// them up to the same PBR quality as everything else without redesigning the look or modeling new
// geometry (both rejected by the project owner -- see weaponModels.js), each skin now also paints a
// grayscale "height" canvas using the exact same panel/plate/seam shapes as the color pass (raised
// plate faces, dark recessed seams/vents, bright bevel edges), then derives a tangent-space normal
// map from it via a finite-difference emboss and an ARM-style map (R = AO, G = roughness, B = 0,
// matching the terrain sets' packing) from the same height values. Mirrored exactly in Java on
// desktop (WorldTextures.paintSmgSkin/paintArSkin + deriveNormalAndArm); keep the two in step.
const SKIN_SIZE = 1024; // was 256; panels/lines below are the old 256-space coordinates x4

function chamferPath(ctx, x, y, w, h, c) {
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + c);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h - c);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

function paintCanvas(size, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext("2d"), size);
  return canvas;
}

function canvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/** A tangent-space (OpenGL convention) normal map embossed from a grayscale height canvas. */
function deriveNormalMap(heightCanvas, size, strength = 2.4) {
  const src = heightCanvas.getContext("2d").getImageData(0, 0, size, size).data;
  const h = (x, y) => src[((y & (size - 1)) * size + (x & (size - 1))) * 4] / 255;
  const out = paintCanvas(size, (ctx) => {
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
        const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
        let nx = -dx, ny = -dy, nz = 1;
        const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= invLen; ny *= invLen; nz *= invLen;
        const i = (y * size + x) * 4;
        img.data[i] = (nx * 0.5 + 0.5) * 255;
        img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
        img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  return canvasTexture(out);
}

/** R = AO (recesses darken), G = roughness (raised/bevel edges read slightly glossier), B = 0. */
function deriveArmMap(heightCanvas, size, baseRoughness) {
  const src = heightCanvas.getContext("2d").getImageData(0, 0, size, size).data;
  const out = paintCanvas(size, (ctx) => {
    const img = ctx.createImageData(size, size);
    for (let p = 0; p < size * size; p++) {
      const height = src[p * 4] / 255;
      const i = p * 4;
      img.data[i] = Math.round((0.55 + height * 0.45) * 255);
      img.data[i + 1] = Math.round(Math.max(0.05, Math.min(1, baseRoughness - (height - 0.5) * 0.3)) * 255);
      img.data[i + 2] = 0;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });
  return canvasTexture(out);
}

function buildSkinMaps(size, paintColor, paintHeight, baseRoughness) {
  const map = canvasTexture(paintCanvas(size, paintColor));
  const heightCanvas = paintCanvas(size, paintHeight);
  return { map, normalMap: deriveNormalMap(heightCanvas, size), armMap: deriveArmMap(heightCanvas, size, baseRoughness) };
}

// SMG skin, after the concept art (Downloads/SMG.jpg): a charcoal body with angular chamfered
// panels, a chevron-ended amber band with black ticks, amber rails and caret glyphs, a vent, and scuffs.
// Mirrored in WorldTextures.paintSmgSkin on desktop; keep the two in step.
const SMG_PANELS = [[32, 32, 480, 280, 40], [544, 40, 448, 256, 48], [32, 368, 336, 232, 32],
                    [416, 336, 576, 288, 48], [32, 656, 416, 320, 56], [496, 664, 496, 312, 40]];

function paintSmgBase(ctx, size) {
  const body = ctx.createLinearGradient(0, 0, 0, size);
  body.addColorStop(0, "#3d4149");
  body.addColorStop(1, "#1d1f24");
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, size, size);
}

function paintSmgSkin(ctx, size) {
  paintSmgBase(ctx, size);
  // Coarse grain (same density as the old 256px pass, scaled up) plus a finer micro-noise pass
  // that only reads as detail at this higher resolution.
  for (let i = 0; i < 6000; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.05)";
    ctx.fillRect(Math.random() * size, Math.random() * size, 4 + Math.random() * 8, 4 + Math.random() * 8);
  }
  for (let i = 0; i < 24000; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.03)";
    ctx.fillRect(Math.random() * size, Math.random() * size, 1, 1);
  }
  // Angular panels: a recessed face with a light outer edge and a dark inner bevel.
  for (const [x, y, w, h, c] of SMG_PANELS) {
    chamferPath(ctx, x, y, w, h, c);
    ctx.fillStyle = "#2a2d33";
    ctx.fill();
    ctx.strokeStyle = "#646b76";
    ctx.lineWidth = 6;
    ctx.stroke();
    chamferPath(ctx, x + 10, y + 10, w - 20, h - 20, c - 8);
    ctx.strokeStyle = "rgba(0,0,0,0.5)";
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  // Vent slits in the lower right (finer, more of them than the 256px version).
  ctx.fillStyle = "#0c0d0f";
  for (let i = 0; i < 10; i++) ctx.fillRect(560, 720 + i * 25, 360, 10);
  // Main amber band: chevron ends, with black ticks across it.
  ctx.beginPath();
  ctx.moveTo(72, 448);
  ctx.lineTo(824, 448);
  ctx.lineTo(912, 488);
  ctx.lineTo(824, 528);
  ctx.lineTo(72, 528);
  ctx.closePath();
  ctx.fillStyle = "#f0a21c";
  ctx.fill();
  ctx.fillStyle = "#1a1b1f";
  for (let x = 136; x < 800; x += 88) ctx.fillRect(x, 464, 24, 48);
  // Thin amber rails.
  ctx.fillStyle = "#e6951a";
  ctx.fillRect(600, 152, 360, 12);
  ctx.fillRect(72, 800, 336, 12);
  // Caret glyphs (one more than before, fits the extra resolution).
  ctx.strokeStyle = "#f0a21c";
  ctx.lineWidth = 10;
  for (const x of [88, 152, 216, 280]) {
    ctx.beginPath();
    ctx.moveTo(x, 736);
    ctx.lineTo(x + 24, 704);
    ctx.lineTo(x + 48, 736);
    ctx.stroke();
  }
  // Scuffs catching the light.
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(640, 280); ctx.lineTo(840, 256); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(240, 600); ctx.lineTo(384, 584); ctx.stroke();
}

function paintSmgHeight(ctx, size) {
  ctx.fillStyle = "rgb(128,128,128)";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    const v = 128 + Math.round((Math.random() - 0.5) * 16);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 3, 3);
  }
  for (const [x, y, w, h, c] of SMG_PANELS) {
    chamferPath(ctx, x, y, w, h, c);
    ctx.fillStyle = "rgb(150,150,150)";
    ctx.fill();
    ctx.strokeStyle = "rgb(195,195,195)";
    ctx.lineWidth = 6;
    ctx.stroke();
    chamferPath(ctx, x + 10, y + 10, w - 20, h - 20, c - 8);
    ctx.strokeStyle = "rgb(70,70,70)";
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  ctx.fillStyle = "rgb(40,40,40)";
  for (let i = 0; i < 10; i++) ctx.fillRect(560, 720 + i * 25, 360, 10);
  ctx.beginPath();
  ctx.moveTo(72, 448);
  ctx.lineTo(824, 448);
  ctx.lineTo(912, 488);
  ctx.lineTo(824, 528);
  ctx.lineTo(72, 528);
  ctx.closePath();
  ctx.fillStyle = "rgb(170,170,170)";
  ctx.fill();
  ctx.fillStyle = "rgb(90,90,90)";
  for (let x = 136; x < 800; x += 88) ctx.fillRect(x, 464, 24, 48);
  ctx.fillStyle = "rgb(165,165,165)";
  ctx.fillRect(600, 152, 360, 12);
  ctx.fillRect(72, 800, 336, 12);
  ctx.strokeStyle = "rgb(175,175,175)";
  ctx.lineWidth = 10;
  for (const x of [88, 152, 216, 280]) {
    ctx.beginPath();
    ctx.moveTo(x, 736);
    ctx.lineTo(x + 24, 704);
    ctx.lineTo(x + 48, 736);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgb(160,160,160)";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(640, 280); ctx.lineTo(840, 256); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(240, 600); ctx.lineTo(384, 584); ctx.stroke();
}

const smgSkinMaps = buildSkinMaps(SKIN_SIZE, paintSmgSkin, paintSmgHeight, 0.55);
export const smgSkinTexture = smgSkinMaps.map;
export const smgSkinNormal = smgSkinMaps.normalMap;
export const smgSkinArm = smgSkinMaps.armMap;

// ---- Procedurally-painted ground texture (no image assets used) ----
export function makeGroundTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#4d8c4d";
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4000; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const g = 90 + Math.floor(Math.random() * 60);
    ctx.fillStyle = `rgba(${g - 60}, ${g}, ${g - 60}, 0.5)`;
    ctx.fillRect(x, y, 2, 2);
  }
  for (let i = 0; i < 40; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 6 + Math.random() * 14;
    ctx.fillStyle = "rgba(120, 100, 60, 0.25)";
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.6, Math.random() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(20, 20);
  return texture;
}

// AR skin, after the concept art (Downloads/AR.jpg): blue-black armor built from faceted plates with
// thin dark seams, slanted vent slots, and a few small red accents. Mirrored in WorldTextures.paintArSkin.
// Coordinates are the old 256-space ones x4 (see SKIN_SIZE above).
const AR_PLATES = [
  [[24, 80], [480, 32], [600, 160], [480, 280], [40, 312]],
  [[560, 56], [992, 88], [984, 312], [672, 280], [560, 184]],
  [[24, 384], [360, 400], [440, 560], [280, 704], [32, 640]],
  [[480, 400], [984, 368], [944, 600], [600, 640], [472, 520]],
  [[40, 760], [368, 728], [496, 856], [400, 1000], [56, 984]],
  [[560, 744], [960, 704], [992, 960], [640, 1000], [520, 880]]
];

function paintArBase(ctx, size) {
  const body = ctx.createLinearGradient(0, 0, 0, size);
  body.addColorStop(0, "#5f646e");
  body.addColorStop(1, "#3f434b");
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, size, size);
}

function paintArSkin(ctx, size) {
  paintArBase(ctx, size);
  for (let i = 0; i < 4800; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? "rgba(0,0,0,0.14)" : "rgba(255,255,255,0.04)";
    ctx.fillRect(Math.random() * size, Math.random() * size, 4 + Math.random() * 8, 4 + Math.random() * 8);
  }
  for (let i = 0; i < 20000; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? "rgba(0,0,0,0.07)" : "rgba(255,255,255,0.025)";
    ctx.fillRect(Math.random() * size, Math.random() * size, 1, 1);
  }
  // Faceted plates: a lit top edge, a dark seam all round.
  for (const plate of AR_PLATES) {
    ctx.beginPath();
    plate.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = "#4f545d";
    ctx.fill();
    ctx.strokeStyle = "#1c1e22";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = "#7d848f";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(plate[0][0], plate[0][1]);
    ctx.lineTo(plate[1][0], plate[1][1]);
    ctx.stroke();
  }
  // Slanted vent slots in the mid plate (a couple more than the 256px version).
  ctx.fillStyle = "#0b0c0e";
  for (let i = 0; i < 8; i++) {
    const x = 680 + i * 48;
    ctx.beginPath();
    ctx.moveTo(x, 416);
    ctx.lineTo(x + 32, 416);
    ctx.lineTo(x - 8, 464);
    ctx.lineTo(x - 40, 464);
    ctx.closePath();
    ctx.fill();
  }
  // Small red accents.
  ctx.fillStyle = "#b3262e";
  ctx.fillRect(56, 824, 160, 16);
  ctx.fillRect(600, 520, 104, 12);
  ctx.fillRect(824, 928, 72, 12);
  // Wear.
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(160, 160); ctx.lineTo(384, 136); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(720, 880); ctx.lineTo(904, 856); ctx.stroke();
}

function paintArHeight(ctx, size) {
  ctx.fillStyle = "rgb(128,128,128)";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    const v = 128 + Math.round((Math.random() - 0.5) * 16);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 3, 3);
  }
  for (const plate of AR_PLATES) {
    ctx.beginPath();
    plate.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = "rgb(150,150,150)";
    ctx.fill();
    ctx.strokeStyle = "rgb(70,70,70)";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = "rgb(195,195,195)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(plate[0][0], plate[0][1]);
    ctx.lineTo(plate[1][0], plate[1][1]);
    ctx.stroke();
  }
  ctx.fillStyle = "rgb(40,40,40)";
  for (let i = 0; i < 8; i++) {
    const x = 680 + i * 48;
    ctx.beginPath();
    ctx.moveTo(x, 416);
    ctx.lineTo(x + 32, 416);
    ctx.lineTo(x - 8, 464);
    ctx.lineTo(x - 40, 464);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = "rgb(155,155,155)";
  ctx.fillRect(56, 824, 160, 16);
  ctx.fillRect(600, 520, 104, 12);
  ctx.fillRect(824, 928, 72, 12);
  ctx.strokeStyle = "rgb(170,170,170)";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(160, 160); ctx.lineTo(384, 136); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(720, 880); ctx.lineTo(904, 856); ctx.stroke();
}

const arSkinMaps = buildSkinMaps(SKIN_SIZE, paintArSkin, paintArHeight, 0.45);
export const arSkinTexture = arSkinMaps.map;
export const arSkinNormal = arSkinMaps.normalMap;
export const arSkinArm = arSkinMaps.armMap;

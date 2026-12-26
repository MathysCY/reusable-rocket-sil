import * as THREE from 'three';

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

let cachedBooster: PbrTextureSet | null = null;
let cachedAsdsDeck: PbrTextureSet | null = null;
let cachedLz1Pad: PbrTextureSet | null = null;
let cachedSmokeSprite: THREE.CanvasTexture | null = null;

// Deterministic fast hash for procedural weathering / soot / concrete grain
function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number, octaves = 4): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1.0;
  for (let i = 0; i < octaves; i++) {
    val += amp * valueNoise2D(x * freq, y * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return val;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function configureTex(canvas: HTMLCanvasElement, isColor: boolean, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-detail procedural Al-Li booster fuselage PBR maps:
 * - Welded barrel ring seams & vertical panel joints
 * - Organic RP-1 re-entry soot weathering gradient on lower 48%
 * - Subtle LOX frost streaks & technical stencil markings
 */
export function getBoosterPbrTextures(): PbrTextureSet {
  if (cachedBooster) return cachedBooster;

  const W = 512;
  const H = 1024;
  const [albedoC, aCtx] = makeCanvas(W, H);
  const [roughC, rCtx] = makeCanvas(W, H);
  const [bumpC, bCtx] = makeCanvas(W, H);

  // Base white aerospace aluminum-lithium paint
  aCtx.fillStyle = '#E6E9EE';
  aCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = '#5c5c5c'; // ~0.36 roughness painted skin
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, W, H);

  // Subtle vertical panel bands & weld rings
  const ringCount = 12;
  for (let i = 1; i < ringCount; i++) {
    const y = Math.round((i / ringCount) * H);
    aCtx.fillStyle = 'rgba(20, 26, 36, 0.14)';
    aCtx.fillRect(0, y, W, 2);
    aCtx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    aCtx.fillRect(0, y + 2, W, 1);

    bCtx.fillStyle = '#555555';
    bCtx.fillRect(0, y, W, 2);
    bCtx.fillStyle = '#9c9c9c';
    bCtx.fillRect(0, y + 2, W, 1);

    rCtx.fillStyle = '#787878';
    rCtx.fillRect(0, y, W, 3);
  }

  // Longitudinal panel seams
  for (let x = 0; x < W; x += 64) {
    aCtx.fillStyle = 'rgba(15, 20, 30, 0.08)';
    aCtx.fillRect(x, 0, 1, H);
    bCtx.fillStyle = '#686868';
    bCtx.fillRect(x, 0, 1, H);
  }

  // Subtle vertical LOX frost condensation band around upper-mid tank (y: 22%..56%)
  const frostGrad = aCtx.createLinearGradient(0, H * 0.22, 0, H * 0.56);
  frostGrad.addColorStop(0, 'rgba(255,255,255,0)');
  frostGrad.addColorStop(0.35, 'rgba(248,252,255,0.42)');
  frostGrad.addColorStop(0.75, 'rgba(240,247,255,0.32)');
  frostGrad.addColorStop(1, 'rgba(255,255,255,0)');
  aCtx.fillStyle = frostGrad;
  aCtx.fillRect(0, H * 0.22, W, H * 0.34);

  // Technical livery & markings (clean aerospace styling, no loud colors)
  // Upper dark collar stripe
  aCtx.fillStyle = '#181B20';
  aCtx.fillRect(0, Math.round(H * 0.06), W, Math.round(H * 0.018));

  // Precision orientation fiducial markers (4 quadrants)
  for (let q = 0; q < 4; q++) {
    const cx = Math.round((q + 0.5) * (W / 4));
    // Vertical registration stripe
    aCtx.fillStyle = '#1F242D';
    aCtx.fillRect(cx - 2, Math.round(H * 0.14), 4, Math.round(H * 0.07));
    // Subtle stencil text
    aCtx.save();
    aCtx.translate(cx, Math.round(H * 0.34));
    aCtx.rotate(-Math.PI / 2);
    aCtx.fillStyle = 'rgba(24, 28, 36, 0.72)';
    aCtx.font = '700 18px "JetBrains Mono", monospace';
    aCtx.textAlign = 'center';
    aCtx.fillText(q % 2 === 0 ? 'SIL-01  STAGE 1' : 'LOX / RP-1  6-DOF', 0, 6);
    aCtx.restore();
  }

  // Realistic atmospheric re-entry RP-1 soot & carbon streaking on bottom 54% of fuselage
  const aImg = aCtx.getImageData(0, 0, W, H);
  const rImg = rCtx.getImageData(0, 0, W, H);
  const ad = aImg.data;
  const rd = rImg.data;

  for (let y = 0; y < H; y++) {
    const v = y / H; // 0 = top, 1 = bottom near octaweb
    const sootBase = Math.max(0, (v - 0.44) / 0.56);
    const sootCurve = Math.pow(sootBase, 1.55);

    for (let x = 0; x < W; x++) {
      // Tile seamlessly horizontally using trig wrap
      const ang = (x / W) * Math.PI * 2;
      const sx = Math.cos(ang) * 2.4 + 4.0;
      const sz = Math.sin(ang) * 2.4 + 4.0;

      // Vertical plume streaks + blotchy soot texture
      const streak = fbm2D(sx * 3.5 + sz * 1.2, v * 5.0, 4);
      const blotch = fbm2D(sx * 1.4, v * 10.0 + 13.7, 3);
      const micro = hash2(x, y) * 0.04;

      // Lower octaweb skirt (bottom 12%) heavily scorched charcoal
      const skirtFactor = Math.max(0, (v - 0.87) / 0.13);
      const sootAmount = Math.min(
        0.92,
        sootCurve * (0.42 + 0.78 * streak) + skirtFactor * 0.65 + (blotch - 0.5) * 0.18 * sootBase
      );

      const idx = (y * W + x) * 4;
      if (sootAmount > 0.01) {
        // Dark brownish-charcoal soot tint (#1c1a18)
        const sR = 26;
        const sG = 24;
        const sB = 22;
        ad[idx] = Math.round(ad[idx] * (1 - sootAmount) + sR * sootAmount);
        ad[idx + 1] = Math.round(ad[idx + 1] * (1 - sootAmount) + sG * sootAmount);
        ad[idx + 2] = Math.round(ad[idx + 2] * (1 - sootAmount) + sB * sootAmount);

        // Soot is matte (higher roughness ~0.82)
        const roughVal = Math.min(245, Math.round(rd[idx] * (1 - sootAmount) + 215 * sootAmount));
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
      }

      // Micro paint grain everywhere
      const grain = Math.round((micro - 0.02) * 255);
      ad[idx] = Math.max(0, Math.min(255, ad[idx] + grain));
      ad[idx + 1] = Math.max(0, Math.min(255, ad[idx + 1] + grain));
      ad[idx + 2] = Math.max(0, Math.min(255, ad[idx + 2] + grain));
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  cachedBooster = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedBooster;
}

/**
 * Weathered Offshore ASDS Steel Deck PBR textures:
 * - Steel plates with weld grids, ocean wear, scorched landing blast zone
 * - High-contrast aviation markings (yellow hazard border, crisp bullseye X)
 */
export function getAsdsDeckPbrTextures(): PbrTextureSet {
  if (cachedAsdsDeck) return cachedAsdsDeck;

  const S = 1024;
  const [albedoC, aCtx] = makeCanvas(S, S);
  const [roughC, rCtx] = makeCanvas(S, S);
  const [bumpC, bCtx] = makeCanvas(S, S);

  // Dark weathered marine steel deck base
  aCtx.fillStyle = '#20242A';
  aCtx.fillRect(0, 0, S, S);
  rCtx.fillStyle = '#b4b4b4';
  rCtx.fillRect(0, 0, S, S);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, S, S);

  // Steel plate grid & subtle panel shade variation
  const plateW = 64;
  const plateH = 128;
  for (let py = 0; py < S; py += plateH) {
    for (let px = 0; px < S; px += plateW) {
      const shade = Math.round((hash2(px, py) - 0.5) * 14);
      const base = 32 + shade;
      aCtx.fillStyle = `rgb(${base}, ${base + 3}, ${base + 8})`;
      aCtx.fillRect(px + 1, py + 1, plateW - 2, plateH - 2);

      // Weld seam lines
      bCtx.strokeStyle = '#606060';
      bCtx.lineWidth = 2;
      bCtx.strokeRect(px, py, plateW, plateH);
    }
  }

  // Organic wear, salt spray, rust speckles & central rocket exhaust blast scorch
  const aImg = aCtx.getImageData(0, 0, S, S);
  const rImg = rCtx.getImageData(0, 0, S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const half = S / 2;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.hypot(dx, dy);
      const n = fbm2D(x * 0.015, y * 0.015, 4);
      const fine = hash2(x, y);

      const idx = (y * S + x) * 4;
      // Blast scorch mark in center (dark carbon + slight soot ring)
      const scorch = Math.max(0, 1 - dist / (0.58 + 0.14 * n));
      const scorch2 = scorch * scorch;
      // Subtle marine oxidation / rust mottling near edges
      const rust = Math.max(0, (n - 0.62) * 2.2) * Math.min(1, dist * 1.1);

      let r = ad[idx];
      let g = ad[idx + 1];
      let b = ad[idx + 2];

      r = r * (1 - scorch2 * 0.68) + 12 * scorch2 * 0.68 + rust * 42;
      g = g * (1 - scorch2 * 0.68) + 12 * scorch2 * 0.68 + rust * 20;
      b = b * (1 - scorch2 * 0.68) + 13 * scorch2 * 0.68 + rust * 10;

      const grit = (fine - 0.5) * 14;
      ad[idx] = Math.max(0, Math.min(255, Math.round(r + grit)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(g + grit)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(b + grit)));

      // Wet / polished steel patches vs rough scorched carbon
      const rough = Math.max(95, Math.min(240, Math.round(160 + (n - 0.5) * 70 + scorch2 * 55)));
      rd[idx] = rough;
      rd[idx + 1] = rough;
      rd[idx + 2] = rough;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // High-visibility weathered deck markings
  aCtx.save();
  // Perimeter yellow caution stripe
  aCtx.strokeStyle = 'rgba(234, 179, 8, 0.78)';
  aCtx.lineWidth = 16;
  aCtx.strokeRect(34, 34, S - 68, S - 68);

  // Outer white landing circle
  aCtx.strokeStyle = 'rgba(232, 236, 242, 0.72)';
  aCtx.lineWidth = 14;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.34, 0, Math.PI * 2);
  aCtx.stroke();

  // Inner circle
  aCtx.strokeStyle = 'rgba(232, 236, 242, 0.45)';
  aCtx.lineWidth = 5;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.16, 0, Math.PI * 2);
  aCtx.stroke();

  // Iconic bold landing X in center
  aCtx.strokeStyle = 'rgba(240, 244, 248, 0.80)';
  aCtx.lineWidth = 18;
  aCtx.lineCap = 'butt';
  const xr = S * 0.11;
  aCtx.beginPath();
  aCtx.moveTo(half - xr, half - xr);
  aCtx.lineTo(half + xr, half + xr);
  aCtx.moveTo(half + xr, half - xr);
  aCtx.lineTo(half - xr, half + xr);
  aCtx.stroke();

  // Deck stencil
  aCtx.fillStyle = 'rgba(226, 232, 240, 0.55)';
  aCtx.font = '700 30px "JetBrains Mono", monospace';
  aCtx.textAlign = 'center';
  aCtx.fillText('ASDS  //  SIL-01', half, S - 74);
  aCtx.restore();

  cachedAsdsDeck = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedAsdsDeck;
}

/**
 * Coastal Concrete LZ-1 Landing Pad PBR textures
 */
export function getLz1PadPbrTextures(): PbrTextureSet {
  if (cachedLz1Pad) return cachedLz1Pad;

  const S = 1024;
  const [albedoC, aCtx] = makeCanvas(S, S);
  const [roughC, rCtx] = makeCanvas(S, S);
  const [bumpC, bCtx] = makeCanvas(S, S);

  aCtx.fillStyle = '#383C42';
  aCtx.fillRect(0, 0, S, S);
  rCtx.fillStyle = '#dedede';
  rCtx.fillRect(0, 0, S, S);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, S, S);

  // Expansion joint concrete slab grid
  const slab = 128;
  for (let y = 0; y < S; y += slab) {
    for (let x = 0; x < S; x += slab) {
      const v = 56 + Math.round((hash2(x, y) - 0.5) * 10);
      aCtx.fillStyle = `rgb(${v}, ${v + 1}, ${v + 2})`;
      aCtx.fillRect(x + 2, y + 2, slab - 4, slab - 4);
      bCtx.strokeStyle = '#525252';
      bCtx.lineWidth = 3;
      bCtx.strokeRect(x, y, slab, slab);
    }
  }

  const aImg = aCtx.getImageData(0, 0, S, S);
  const ad = aImg.data;
  const half = S / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dist = Math.hypot((x - half) / half, (y - half) / half);
      const n = fbm2D(x * 0.02, y * 0.02, 4);
      const fine = (hash2(x, y) - 0.5) * 18;
      const blast = Math.max(0, 1 - dist / (0.55 + 0.1 * n));
      const dark = blast * blast * 0.52;
      const idx = (y * S + x) * 4;
      ad[idx] = Math.max(0, Math.min(255, Math.round(ad[idx] * (1 - dark) + 18 * dark + fine)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(ad[idx + 1] * (1 - dark) + 18 * dark + fine)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(ad[idx + 2] * (1 - dark) + 19 * dark + fine)));
    }
  }
  aCtx.putImageData(aImg, 0, 0);

  // Crisp concrete aviation pad markings
  aCtx.strokeStyle = 'rgba(234, 179, 8, 0.85)';
  aCtx.lineWidth = 14;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.44, 0, Math.PI * 2);
  aCtx.stroke();

  aCtx.strokeStyle = 'rgba(241, 245, 249, 0.78)';
  aCtx.lineWidth = 12;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.24, 0, Math.PI * 2);
  aCtx.stroke();

  aCtx.fillStyle = 'rgba(241, 245, 249, 0.82)';
  aCtx.font = '700 84px "Inter", sans-serif';
  aCtx.textAlign = 'center';
  aCtx.textBaseline = 'middle';
  aCtx.fillText('LZ-1', half, half);

  cachedLz1Pad = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedLz1Pad;
}

/**
 * Soft organic puff texture for GPU impingement dust / steam / LOX vapor
 */
export function getSmokeSpriteTexture(): THREE.CanvasTexture {
  if (cachedSmokeSprite) return cachedSmokeSprite;

  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const half = S / 2;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      const radial = Math.max(0, 1 - r);
      const soft = Math.pow(radial, 1.85);
      const n = fbm2D(x * 0.065 + 7.1, y * 0.065 + 3.4, 3);
      const alpha = Math.max(0, Math.min(1, soft * (0.58 + 0.65 * n)));

      const idx = (y * S + x) * 4;
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      d[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  cachedSmokeSprite = new THREE.CanvasTexture(c);
  cachedSmokeSprite.colorSpace = THREE.SRGBColorSpace;
  cachedSmokeSprite.needsUpdate = true;
  return cachedSmokeSprite;
}

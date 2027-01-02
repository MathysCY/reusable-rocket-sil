import * as THREE from 'three';

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

let cachedOrbitalBooster: PbrTextureSet | null = null;
let cachedHopperBooster: PbrTextureSet | null = null;
let cachedAsdsDeck: PbrTextureSet | null = null;
let cachedLz1Pad: PbrTextureSet | null = null;
let cachedConcreteApron: PbrTextureSet | null = null;
let cachedCarbonLeg: PbrTextureSet | null = null;
let cachedSmokeSprite: THREE.CanvasTexture | null = null;
let cachedFloridaFoliage: { pineMap: THREE.CanvasTexture; scrubMap: THREE.CanvasTexture } | null = null;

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
  tex.wrapS = repeatX > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeatY > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 16;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-Resolution (1024 x 2048) Orbital Stage 1 Al-Li Booster Fuselage PBR Maps:
 * - Friction-stir welded barrel rings, longitudinal stringer panel seams, fastener lines & hatches
 * - Cryogenic LOX tank frost band, authentic SpaceX photogrammetry roll targets & flight stencils
 * - Realistic multi-octave RP-1 aerodynamic re-entry soot streaking with matte/gloss roughness contrast
 */
export function getBoosterPbrTextures(isOrbital = true): PbrTextureSet {
  if (!isOrbital) return getHopperPbrTextures();
  if (cachedOrbitalBooster) return cachedOrbitalBooster;

  const W = 1024;
  const H = 2048;
  const [albedoC, aCtx] = makeCanvas(W, H);
  const [roughC, rCtx] = makeCanvas(W, H);
  const [bumpC, bCtx] = makeCanvas(W, H);

  // Clean aerospace white base paint (slightly warm industrial tone)
  aCtx.fillStyle = '#E8EBF0';
  aCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = '#565656';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, W, H);

  // Subtle per-barrel panel tonal variation (14 welded Al-Li tank rings)
  const ringCount = 14;
  for (let i = 0; i < ringCount; i++) {
    const y0 = Math.round((i / ringCount) * H);
    const y1 = Math.round(((i + 1) / ringCount) * H);
    const delta = Math.round((hash2(i, 7) - 0.5) * 9);
    const base = 232 + delta;
    aCtx.fillStyle = `rgb(${base}, ${base + 2}, ${base + 5})`;
    aCtx.fillRect(0, y0, W, y1 - y0);

    if (i > 0) {
      // Recessed friction-stir weld seam + specular highlight bevel
      aCtx.fillStyle = 'rgba(18, 24, 34, 0.22)';
      aCtx.fillRect(0, y0, W, 3);
      aCtx.fillStyle = 'rgba(255, 255, 255, 0.34)';
      aCtx.fillRect(0, y0 + 3, W, 2);

      bCtx.fillStyle = '#484848';
      bCtx.fillRect(0, y0, W, 3);
      bCtx.fillStyle = '#a8a8a8';
      bCtx.fillRect(0, y0 + 3, W, 2);

      rCtx.fillStyle = '#8a8a8a';
      rCtx.fillRect(0, y0 - 1, W, 6);
    }
  }

  // Longitudinal panel seams & subtle rivet/fastener ticks
  for (let x = 0; x < W; x += 128) {
    aCtx.fillStyle = 'rgba(15, 20, 30, 0.11)';
    aCtx.fillRect(x, 0, 2, H);
    bCtx.fillStyle = '#626262';
    bCtx.fillRect(x, 0, 2, H);

    // Subtle fastener dots along seams
    bCtx.fillStyle = '#9e9e9e';
    for (let ry = 16; ry < H; ry += 28) {
      bCtx.fillRect(x + 4, ry, 2, 2);
      bCtx.fillRect(x - 4, ry, 2, 2);
    }
  }

  // Cryogenic LOX tank frost band (upper-mid fuselage, icy matte roughness!)
  const frostGrad = aCtx.createLinearGradient(0, H * 0.2, 0, H * 0.56);
  frostGrad.addColorStop(0, 'rgba(255,255,255,0)');
  frostGrad.addColorStop(0.28, 'rgba(248,252,255,0.52)');
  frostGrad.addColorStop(0.72, 'rgba(238,246,255,0.40)');
  frostGrad.addColorStop(1, 'rgba(255,255,255,0)');
  aCtx.fillStyle = frostGrad;
  aCtx.fillRect(0, H * 0.2, W, H * 0.36);

  const frostRough = rCtx.createLinearGradient(0, H * 0.2, 0, H * 0.56);
  frostRough.addColorStop(0, 'rgba(180,180,180,0)');
  frostRough.addColorStop(0.5, 'rgba(195,195,195,0.55)');
  frostRough.addColorStop(1, 'rgba(180,180,180,0)');
  rCtx.fillStyle = frostRough;
  rCtx.fillRect(0, H * 0.2, W, H * 0.36);

  // Upper interstage collar & separation band
  aCtx.fillStyle = '#15181E';
  aCtx.fillRect(0, Math.round(H * 0.045), W, Math.round(H * 0.02));
  aCtx.fillStyle = '#252B36';
  aCtx.fillRect(0, Math.round(H * 0.068), W, Math.round(H * 0.008));

  // Service hatches, umbilical quick-disconnects, photogrammetry targets & crisp vertical flight stencils
  for (let q = 0; q < 4; q++) {
    const cx = Math.round((q + 0.5) * (W / 4));

    // Avionics / COPV inspection hatch panel
    aCtx.strokeStyle = 'rgba(25, 30, 40, 0.42)';
    aCtx.lineWidth = 2;
    aCtx.strokeRect(cx - 22, Math.round(H * 0.12), 44, 62);
    bCtx.strokeStyle = '#4e4e4e';
    bCtx.lineWidth = 3;
    bCtx.strokeRect(cx - 22, Math.round(H * 0.12), 44, 62);

    // Photogrammetry black/white tracking bowtie target
    const ty = Math.round(H * 0.215);
    aCtx.fillStyle = '#12151C';
    aCtx.fillRect(cx - 14, ty - 14, 14, 14);
    aCtx.fillRect(cx, ty, 14, 14);
    aCtx.fillStyle = '#F8FAFC';
    aCtx.fillRect(cx, ty - 14, 14, 14);
    aCtx.fillRect(cx - 14, ty, 14, 14);
    aCtx.strokeStyle = 'rgba(15,23,42,0.5)';
    aCtx.lineWidth = 1.5;
    aCtx.strokeRect(cx - 14, ty - 14, 28, 28);

    // Crisp vertical stage markings
    aCtx.save();
    aCtx.translate(cx, Math.round(H * 0.37));
    aCtx.rotate(-Math.PI / 2);
    aCtx.fillStyle = 'rgba(20, 25, 34, 0.84)';
    aCtx.font = '700 34px "JetBrains Mono", monospace';
    aCtx.textAlign = 'center';
    aCtx.fillText(q % 2 === 0 ? 'B1096   STAGE 1' : 'LOX / RP-1   FLIGHT', 0, 12);
    aCtx.restore();

    // Lower leg attachment fairing witness marks
    aCtx.fillStyle = 'rgba(28, 33, 42, 0.55)';
    aCtx.fillRect(cx - 3, Math.round(H * 0.72), 6, 42);
  }

  // Multi-octave RP-1 re-entry soot streaking & subtle metallic micro-grain
  const aImg = aCtx.getImageData(0, 0, W, H);
  const rImg = rCtx.getImageData(0, 0, W, H);
  const bImg = bCtx.getImageData(0, 0, W, H);
  const ad = aImg.data;
  const rd = rImg.data;
  const bd = bImg.data;

  for (let y = 0; y < H; y++) {
    const v = y / H;
    const sootBase = Math.max(0, (v - 0.38) / 0.62);
    const sootCurve = Math.pow(sootBase, 1.58);
    const skirtFactor = Math.max(0, (v - 0.85) / 0.15);

    for (let x = 0; x < W; x++) {
      const ang = (x / W) * Math.PI * 2;
      const sx = Math.cos(ang) * 2.4 + 4.0;
      const sz = Math.sin(ang) * 2.4 + 4.0;

      // Vertical aerodynamic exhaust soot streaks + fine pyrolysis mottling
      const streak = fbm2D(sx * 4.2 + sz * 1.4, v * 4.5, 4);
      const fineStreak = fbm2D(sx * 11.0, v * 9.0 + 7.2, 3);
      const blotch = fbm2D(sx * 1.8, v * 12.0 + 13.7, 2);
      const micro = hash2(x, y) - 0.5;

      const sootAmount = Math.min(
        0.93,
        sootCurve * (0.36 + 0.58 * streak + 0.24 * fineStreak) +
          skirtFactor * 0.68 +
          (blotch - 0.5) * 0.16 * sootBase
      );

      const idx = (y * W + x) * 4;
      if (sootAmount > 0.01) {
        // Warm burnt-kerosene brown tint at mid-soot transitioning to deep carbon charcoal near octaweb
        const midWarm = Math.sin(Math.min(1, sootAmount) * Math.PI) * 14;
        const sootR = 23 + midWarm;
        const sootG = 21 + midWarm * 0.65;
        const sootB = 20 + midWarm * 0.25;

        ad[idx] = Math.round(ad[idx] * (1 - sootAmount) + sootR * sootAmount);
        ad[idx + 1] = Math.round(ad[idx + 1] * (1 - sootAmount) + sootG * sootAmount);
        ad[idx + 2] = Math.round(ad[idx + 2] * (1 - sootAmount) + sootB * sootAmount);

        const roughVal = Math.min(246, Math.round(rd[idx] * (1 - sootAmount) + 224 * sootAmount));
        rd[idx] = roughVal;
        rd[idx + 1] = roughVal;
        rd[idx + 2] = roughVal;
      }

      const grain = Math.round(micro * 8);
      ad[idx] = Math.max(0, Math.min(255, ad[idx] + grain));
      ad[idx + 1] = Math.max(0, Math.min(255, ad[idx + 1] + grain));
      ad[idx + 2] = Math.max(0, Math.min(255, ad[idx + 2] + grain));

      const bGrain = Math.round(micro * 6);
      bd[idx] = Math.max(0, Math.min(255, bd[idx] + bGrain));
      bd[idx + 1] = bd[idx];
      bd[idx + 2] = bd[idx];
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  cachedOrbitalBooster = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedOrbitalBooster;
}

/**
 * High-Resolution (1024 x 1024) Hopper VTVL Demonstrator PBR Livery
 */
export function getHopperPbrTextures(): PbrTextureSet {
  if (cachedHopperBooster) return cachedHopperBooster;

  const W = 1024;
  const H = 1024;
  const [albedoC, aCtx] = makeCanvas(W, H);
  const [roughC, rCtx] = makeCanvas(W, H);
  const [bumpC, bCtx] = makeCanvas(W, H);

  aCtx.fillStyle = '#EDF0F5';
  aCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = '#4c4c4c';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, W, H);

  for (let i = 1; i < 10; i++) {
    const y = Math.round((i / 10) * H);
    aCtx.fillStyle = 'rgba(20, 26, 36, 0.16)';
    aCtx.fillRect(0, y, W, 3);
    aCtx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    aCtx.fillRect(0, y + 3, W, 2);
    bCtx.fillStyle = '#525252';
    bCtx.fillRect(0, y, W, 3);
    bCtx.fillStyle = '#9e9e9e';
    bCtx.fillRect(0, y + 3, W, 2);
  }

  for (let x = 0; x < W; x += 128) {
    aCtx.fillStyle = 'rgba(18, 22, 30, 0.10)';
    aCtx.fillRect(x, 0, 2, H);
    bCtx.fillStyle = '#626262';
    bCtx.fillRect(x, 0, 2, H);
  }

  // Test demonstrator telemetry checker collar & graphite bands
  aCtx.fillStyle = '#181D25';
  aCtx.fillRect(0, Math.round(H * 0.075), W, Math.round(H * 0.032));
  for (let i = 0; i < 16; i++) {
    if (i % 2 === 0) {
      aCtx.fillStyle = '#F8FAFC';
      aCtx.fillRect(i * (W / 16), Math.round(H * 0.075), W / 16, Math.round(H * 0.016));
    } else {
      aCtx.fillStyle = '#F8FAFC';
      aCtx.fillRect(i * (W / 16), Math.round(H * 0.091), W / 16, Math.round(H * 0.016));
    }
  }
  aCtx.fillStyle = '#1B2028';
  aCtx.fillRect(0, Math.round(H * 0.84), W, Math.round(H * 0.045));

  for (let q = 0; q < 4; q++) {
    const cx = Math.round((q + 0.5) * (W / 4));
    aCtx.save();
    aCtx.translate(cx, Math.round(H * 0.46));
    aCtx.rotate(-Math.PI / 2);
    aCtx.fillStyle = 'rgba(20, 24, 34, 0.82)';
    aCtx.font = '700 32px "JetBrains Mono", monospace';
    aCtx.textAlign = 'center';
    aCtx.fillText(q % 2 === 0 ? 'HOPPER   VTVL-01' : 'TEST ARTICLE   6-DOF', 0, 10);
    aCtx.restore();
  }

  // Subtle exhaust weathering near base skirt
  const aImg = aCtx.getImageData(0, 0, W, H);
  const ad = aImg.data;
  for (let y = Math.round(H * 0.72); y < H; y++) {
    const v = (y - H * 0.72) / (H * 0.28);
    for (let x = 0; x < W; x++) {
      const n = fbm2D(x * 0.015, y * 0.015, 3);
      const scorch = Math.min(0.45, Math.pow(v, 1.8) * (0.35 + 0.4 * n));
      const idx = (y * W + x) * 4;
      ad[idx] = Math.round(ad[idx] * (1 - scorch) + 28 * scorch);
      ad[idx + 1] = Math.round(ad[idx + 1] * (1 - scorch) + 26 * scorch);
      ad[idx + 2] = Math.round(ad[idx + 2] * (1 - scorch) + 25 * scorch);
    }
  }
  aCtx.putImageData(aImg, 0, 0);

  cachedHopperBooster = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedHopperBooster;
}

/**
 * Ultra-Crisp 2K (2048 x 1200 -> exact 1.706:1 matching 92m x 54m) ASDS Steel Deck PBR Textures:
 * - Welded heavy marine steel plates, anti-skid micro-texture, salt/rust weathering, Merlin scorch halo
 * - Razor-sharp circular landing rings, iconic weathered X, yellow safety perimeter & stencils
 */
export function getAsdsDeckPbrTextures(): PbrTextureSet {
  if (cachedAsdsDeck) return cachedAsdsDeck;

  const W = 2048;
  const H = 1200;
  const [albedoC, aCtx] = makeCanvas(W, H);
  const [roughC, rCtx] = makeCanvas(W, H);
  const [bumpC, bCtx] = makeCanvas(W, H);

  aCtx.fillStyle = '#1E2228';
  aCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = '#b8b8b8';
  rCtx.fillRect(0, 0, W, H);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, W, H);

  // Welded heavy steel deck plates with subtle per-plate steel tone and raised weld beads
  const plateW = 128;
  const plateH = 120;
  for (let py = 0; py < H; py += plateH) {
    for (let px = 0; px < W; px += plateW) {
      const shade = Math.round((hash2(px, py) - 0.5) * 16);
      const base = 34 + shade;
      aCtx.fillStyle = `rgb(${base}, ${base + 3}, ${base + 8})`;
      aCtx.fillRect(px + 2, py + 2, plateW - 4, plateH - 4);

      // Recessed seam + weld ridge in bump map
      bCtx.strokeStyle = '#505050';
      bCtx.lineWidth = 4;
      bCtx.strokeRect(px, py, plateW, plateH);
      bCtx.strokeStyle = '#9c9c9c';
      bCtx.lineWidth = 1.5;
      bCtx.strokeRect(px + 3, py + 3, plateW - 6, plateH - 6);
    }
  }

  const aImg = aCtx.getImageData(0, 0, W, H);
  const rImg = rCtx.getImageData(0, 0, W, H);
  const bImg = bCtx.getImageData(0, 0, W, H);
  const ad = aImg.data;
  const rd = rImg.data;
  const bd = bImg.data;
  const cx = W / 2;
  const cy = H / 2;
  const radNorm = H * 0.48;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dist = Math.hypot(x - cx, y - cy) / radNorm;
      const n = fbm2D(x * 0.0085, y * 0.0085, 4);
      const nFine = fbm2D(x * 0.042 + 17.3, y * 0.042 + 5.1, 2);
      const fine = hash2(x, y);

      const idx = (y * W + x) * 4;
      const scorch = Math.max(0, 1 - dist / (0.86 + 0.18 * n));
      const scorch2 = scorch * scorch;
      const rust = Math.max(0, (n - 0.58) * 2.4) * Math.min(1, dist * 0.92);
      const saltWear = Math.max(0, (nFine - 0.65) * 1.4) * Math.min(1, dist);

      let r = ad[idx];
      let g = ad[idx + 1];
      let b = ad[idx + 2];

      r = r * (1 - scorch2 * 0.72) + 11 * scorch2 * 0.72 + rust * 42 + saltWear * 18;
      g = g * (1 - scorch2 * 0.72) + 11 * scorch2 * 0.72 + rust * 19 + saltWear * 19;
      b = b * (1 - scorch2 * 0.72) + 12 * scorch2 * 0.72 + rust * 9 + saltWear * 21;

      const grit = (fine - 0.5) * 14;
      ad[idx] = Math.max(0, Math.min(255, Math.round(r + grit)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(g + grit)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(b + grit)));

      const rough = Math.max(92, Math.min(242, Math.round(156 + (n - 0.5) * 70 + scorch2 * 58 + (fine - 0.5) * 20)));
      rd[idx] = rough;
      rd[idx + 1] = rough;
      rd[idx + 2] = rough;

      // Subtle anti-skid marine coating bump micro-relief
      const bumpDelta = Math.round((fine - 0.5) * 18 + (nFine - 0.5) * 14);
      const bv = Math.max(0, Math.min(255, bd[idx] + bumpDelta));
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  aCtx.save();
  // Yellow hazard deck perimeter + corner chevrons
  aCtx.strokeStyle = 'rgba(234, 179, 8, 0.82)';
  aCtx.lineWidth = 22;
  aCtx.strokeRect(48, 48, W - 96, H - 96);

  // Inner thin dashed maritime margin
  aCtx.strokeStyle = 'rgba(234, 179, 8, 0.35)';
  aCtx.lineWidth = 5;
  aCtx.setLineDash([28, 22]);
  aCtx.strokeRect(86, 86, W - 172, H - 172);
  aCtx.setLineDash([]);

  // Perfectly circular landing rings (exact aspect-ratio on 92m x 54m deck)
  aCtx.strokeStyle = 'rgba(236, 240, 246, 0.80)';
  aCtx.lineWidth = 22;
  aCtx.beginPath();
  aCtx.arc(cx, cy, H * 0.345, 0, Math.PI * 2);
  aCtx.stroke();

  aCtx.strokeStyle = 'rgba(232, 236, 242, 0.48)';
  aCtx.lineWidth = 8;
  aCtx.beginPath();
  aCtx.arc(cx, cy, H * 0.185, 0, Math.PI * 2);
  aCtx.stroke();

  // Subtle compass alignment tick marks on outer ring
  aCtx.strokeStyle = 'rgba(241, 245, 249, 0.58)';
  aCtx.lineWidth = 6;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r0 = H * 0.345 - 16;
    const r1 = H * 0.345 + 16;
    aCtx.beginPath();
    aCtx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    aCtx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    aCtx.stroke();
  }

  // Iconic bold SpaceX X bullseye
  aCtx.strokeStyle = 'rgba(244, 247, 250, 0.86)';
  aCtx.lineWidth = 28;
  aCtx.lineCap = 'butt';
  const xr = H * 0.118;
  aCtx.beginPath();
  aCtx.moveTo(cx - xr, cy - xr);
  aCtx.lineTo(cx + xr, cy + xr);
  aCtx.moveTo(cx + xr, cy - xr);
  aCtx.lineTo(cx - xr, cy + xr);
  aCtx.stroke();

  // Authentic weathered central soot overlay on top of the painted X so it looks flown!
  const sootOver = aCtx.createRadialGradient(cx, cy, 8, cx, cy, H * 0.22);
  sootOver.addColorStop(0, 'rgba(12, 12, 14, 0.42)');
  sootOver.addColorStop(0.55, 'rgba(16, 15, 14, 0.18)');
  sootOver.addColorStop(1, 'rgba(16, 15, 14, 0.0)');
  aCtx.fillStyle = sootOver;
  aCtx.fillRect(cx - H * 0.25, cy - H * 0.25, H * 0.5, H * 0.5);

  // Maritime ASDS deck stencils
  aCtx.fillStyle = 'rgba(226, 232, 240, 0.68)';
  aCtx.font = '700 46px "JetBrains Mono", monospace';
  aCtx.textAlign = 'center';
  aCtx.fillText('OCISLY   //   ASDS-01', cx, H - 92);
  aCtx.fillStyle = 'rgba(234, 179, 8, 0.72)';
  aCtx.font = '700 34px "JetBrains Mono", monospace';
  aCtx.fillText('KEEP CLEAR — AUTONOMOUS SPACEPORT DRONE SHIP', cx, 114);
  aCtx.restore();

  cachedAsdsDeck = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedAsdsDeck;
}

/**
 * Ultra-Crisp 2K (2048 x 2048) Cape Canaveral LZ-1 Sunlit Florida Concrete Landing Pad PBR Maps:
 * - Authentic weathered light-gray SpaceX Portland concrete matching the 26 cm/px satellite blast apron
 * - Poured concrete expansion-joint slabs, aggregate grain, charcoal RP-1 exhaust blast-scorch center
 * - Crisp SpaceX white bullseye, high-visibility yellow safety ring, compass ticks & LZ-1 stencil
 */
export function getLz1PadPbrTextures(): PbrTextureSet {
  if (cachedLz1Pad) return cachedLz1Pad;

  const S = 2048;
  const [albedoC, aCtx] = makeCanvas(S, S);
  const [roughC, rCtx] = makeCanvas(S, S);
  const [bumpC, bCtx] = makeCanvas(S, S);

  aCtx.fillStyle = '#B8B5AC';
  aCtx.fillRect(0, 0, S, S);
  rCtx.fillStyle = '#e0e0e0';
  rCtx.fillRect(0, 0, S, S);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, S, S);

  // Poured heavy reinforced sunlit concrete slabs (16 x 16 grid) with recessed expansion joints
  const slab = 128;
  for (let y = 0; y < S; y += slab) {
    for (let x = 0; x < S; x += slab) {
      const v = 176 + Math.round((hash2(x, y) - 0.5) * 16);
      aCtx.fillStyle = `rgb(${v + 4}, ${v + 1}, ${v - 7})`;
      aCtx.fillRect(x + 2, y + 2, slab - 4, slab - 4);

      aCtx.strokeStyle = 'rgba(72, 70, 64, 0.34)';
      aCtx.lineWidth = 3;
      aCtx.strokeRect(x, y, slab, slab);

      bCtx.strokeStyle = '#3c3c3c';
      bCtx.lineWidth = 4;
      bCtx.strokeRect(x, y, slab, slab);
      bCtx.strokeStyle = '#a0a0a0';
      bCtx.lineWidth = 1.5;
      bCtx.strokeRect(x + 3, y + 3, slab - 6, slab - 6);
    }
  }

  // Pixel-level concrete aggregate micro-grain, weathering stains, blast scorch & warm outer apron blend
  const aImg = aCtx.getImageData(0, 0, S, S);
  const rImg = rCtx.getImageData(0, 0, S, S);
  const bImg = bCtx.getImageData(0, 0, S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const bd = bImg.data;
  const half = S / 2;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);

      const nMacro = fbm2D(x * 0.007, y * 0.007, 4);
      const nMicro = fbm2D(x * 0.045 + 11.4, y * 0.045 + 3.2, 2);
      const grit = hash2(x, y) - 0.5;

      // Radial RP-1 exhaust impingement scorch rays from past Falcon 9 landings (centered on impact zone)
      const rays = 0.85 + 0.25 * fbm2D(Math.cos(ang) * 3.0 + 4.0, Math.sin(ang) * 3.0 + dist * 4.0, 3);
      const blast = Math.max(0, 1 - dist / (0.56 * rays));
      const scorch = Math.pow(blast, 1.75) * 0.68;
      // Seamless blend near outer pad perimeter (dist > 0.84) into sun-bleached Cape Canaveral crushed limestone apron
      const outerBleach = Math.max(0, Math.min(1, (dist - 0.82) / 0.16));

      const idx = (y * S + x) * 4;
      let r = ad[idx] + (nMacro - 0.5) * 20 + (nMicro - 0.5) * 14 + grit * 18;
      let g = ad[idx + 1] + (nMacro - 0.5) * 19 + (nMicro - 0.5) * 14 + grit * 18;
      let b = ad[idx + 2] + (nMacro - 0.5) * 17 + (nMicro - 0.5) * 13 + grit * 16;

      // Blend charcoal rocket exhaust scorch in center, sun-bleached limestone dust at perimeter
      r = r * (1 - scorch) + 46 * scorch;
      g = g * (1 - scorch) + 45 * scorch;
      b = b * (1 - scorch) + 44 * scorch;

      r = r * (1 - outerBleach * 0.65) + 216 * (outerBleach * 0.65);
      g = g * (1 - outerBleach * 0.65) + 207 * (outerBleach * 0.65);
      b = b * (1 - outerBleach * 0.65) + 188 * (outerBleach * 0.65);

      ad[idx] = Math.max(0, Math.min(255, Math.round(r)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));

      const rough = Math.max(145, Math.min(250, Math.round(218 + (nMacro - 0.5) * 34 + grit * 20 - scorch * 28)));
      rd[idx] = rough;
      rd[idx + 1] = rough;
      rd[idx + 2] = rough;

      const bv = Math.max(0, Math.min(255, Math.round(bd[idx] + (nMicro - 0.5) * 26 + grit * 22)));
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  aCtx.save();
  // Outer Cape Canaveral high-contrast dark border + yellow safety perimeter ring
  aCtx.strokeStyle = 'rgba(38, 42, 48, 0.55)';
  aCtx.lineWidth = 42;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.435, 0, Math.PI * 2);
  aCtx.stroke();

  aCtx.strokeStyle = 'rgba(234, 179, 8, 0.92)';
  aCtx.lineWidth = 24;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.435, 0, Math.PI * 2);
  aCtx.stroke();

  // Secondary dashed approach clearance ring
  aCtx.strokeStyle = 'rgba(32, 38, 48, 0.42)';
  aCtx.lineWidth = 8;
  aCtx.setLineDash([36, 28]);
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.34, 0, Math.PI * 2);
  aCtx.stroke();
  aCtx.setLineDash([]);

  // Primary SpaceX dark-edged crisp white bullseye circle
  aCtx.strokeStyle = 'rgba(25, 30, 38, 0.45)';
  aCtx.lineWidth = 34;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.245, 0, Math.PI * 2);
  aCtx.stroke();

  aCtx.strokeStyle = 'rgba(248, 250, 252, 0.94)';
  aCtx.lineWidth = 22;
  aCtx.beginPath();
  aCtx.arc(half, half, S * 0.245, 0, Math.PI * 2);
  aCtx.stroke();

  // Cardinal alignment ticks (N/E/S/W)
  aCtx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
  aCtx.lineWidth = 10;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    aCtx.beginPath();
    aCtx.moveTo(half + Math.cos(a) * S * 0.265, half + Math.sin(a) * S * 0.265);
    aCtx.lineTo(half + Math.cos(a) * S * 0.325, half + Math.sin(a) * S * 0.325);
    aCtx.stroke();
  }

  // Iconic bold LZ-1 stencil + subtle scorch patina
  aCtx.fillStyle = 'rgba(248, 250, 252, 0.90)';
  aCtx.font = '800 176px "Inter", sans-serif';
  aCtx.textAlign = 'center';
  aCtx.textBaseline = 'middle';
  aCtx.fillText('LZ-1', half, half);

  aCtx.fillStyle = 'rgba(42, 46, 52, 0.78)';
  aCtx.font = '700 38px "JetBrains Mono", monospace';
  aCtx.fillText('CAPE CANAVERAL  //  COMPLEX 13', half, half + S * 0.38);

  // Subtle translucent scorch glaze over center markings so paint sits inside the real concrete blast zone
  const glaze = aCtx.createRadialGradient(half, half, 12, half, half, S * 0.25);
  glaze.addColorStop(0, 'rgba(18, 18, 20, 0.32)');
  glaze.addColorStop(0.55, 'rgba(24, 23, 22, 0.14)');
  glaze.addColorStop(1, 'rgba(24, 23, 22, 0.0)');
  aCtx.fillStyle = glaze;
  aCtx.fillRect(half - S * 0.3, half - S * 0.3, S * 0.6, S * 0.6);
  aCtx.restore();

  cachedLz1Pad = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedLz1Pad;
}

/**
 * High-Resolution (512 x 512) Botanical Alpha-Cutout Textures for Cape Canaveral Flora:
 * - pineMap: Florida Slash Pine (Pinus elliottii) with gnarly bark trunk, open lower boughs & feathery irregular needle clusters
 * - scrubMap: Coastal Saw Palmetto & Live Oak scrub thicket hugging the ground with radiating fronds & ragged foliage crest
 */
export function getFloridaFoliageTextures(): {
  pineMap: THREE.CanvasTexture;
  scrubMap: THREE.CanvasTexture;
} {
  if (cachedFloridaFoliage) return cachedFloridaFoliage;

  const S = 512;
  let seed = 771239;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // ---------- 1. Florida Slash Pine (Pinus elliottii) ----------
  const [pineC, pCtx] = makeCanvas(S, S);
  pCtx.clearRect(0, 0, S, S);

  // Tapered crooked pine trunk & main upper boughs
  pCtx.lineCap = 'round';
  const trunkPts: [number, number][] = [];
  let tx = S * 0.5;
  for (let i = 0; i <= 14; i++) {
    const f = i / 14;
    const ty = S * (0.995 - f * 0.78);
    tx += (rand() - 0.5) * 9;
    trunkPts.push([tx, ty]);
  }
  for (let i = 0; i < trunkPts.length - 1; i++) {
    const f = i / (trunkPts.length - 1);
    const w = 18 * (1 - f * 0.68);
    pCtx.strokeStyle = i % 2 === 0 ? '#5c4b3c' : '#4a3b2e';
    pCtx.lineWidth = w;
    pCtx.beginPath();
    pCtx.moveTo(trunkPts[i][0], trunkPts[i][1]);
    pCtx.lineTo(trunkPts[i + 1][0], trunkPts[i + 1][1]);
    pCtx.stroke();
  }

  // Irregular upper boughs & layered umbrella pine needle clusters
  const branchCenters: { x: number; y: number; rx: number; ry: number; shade: number }[] = [
    { x: S * 0.50, y: S * 0.14, rx: 105, ry: 44, shade: 1.08 },
    { x: S * 0.34, y: S * 0.24, rx: 112, ry: 42, shade: 0.98 },
    { x: S * 0.66, y: S * 0.22, rx: 108, ry: 42, shade: 1.02 },
    { x: S * 0.27, y: S * 0.36, rx: 118, ry: 45, shade: 0.88 },
    { x: S * 0.73, y: S * 0.35, rx: 114, ry: 46, shade: 0.92 },
    { x: S * 0.50, y: S * 0.31, rx: 122, ry: 48, shade: 0.94 },
    { x: S * 0.36, y: S * 0.49, rx: 106, ry: 38, shade: 0.76 },
    { x: S * 0.64, y: S * 0.47, rx: 102, ry: 38, shade: 0.80 },
    { x: S * 0.50, y: S * 0.54, rx: 92, ry: 34, shade: 0.72 },
  ];

  // Draw supporting woody branches out to clusters
  for (const bc of branchCenters) {
    pCtx.strokeStyle = '#4a3c30';
    pCtx.lineWidth = 5.5;
    pCtx.beginPath();
    pCtx.moveTo(S * 0.5, bc.y + 28);
    pCtx.lineTo(bc.x, bc.y + 6);
    pCtx.stroke();
  }

  // Paint thousands of radiating fine pine-needle tufts with built-in interior AO & bright sunlit tips
  for (const bc of branchCenters) {
    const tuftCount = 145;
    for (let t = 0; t < tuftCount; t++) {
      const ang = rand() * Math.PI * 2;
      const rad = Math.pow(rand(), 0.62);
      const cx = bc.x + Math.cos(ang) * bc.rx * rad;
      const cy = bc.y + Math.sin(ang) * bc.ry * rad;
      // Higher & outer tufts catch more sunlight; lower & inner tufts have deep interior shadow
      const heightLight = 0.52 + 0.55 * (1 - (cy - bc.y + bc.ry) / (2 * bc.ry + 1));
      const v = Math.max(0.28, Math.min(1.0, bc.shade * heightLight * (0.78 + rand() * 0.34)));
      const r = Math.round(168 * v + rand() * 14);
      const g = Math.round(212 * v + rand() * 16);
      const b = Math.round(152 * v + rand() * 12);
      pCtx.strokeStyle = `rgb(${r}, ${g}, ${b})`;
      pCtx.lineWidth = 1.6 + rand() * 1.9;

      // 6-9 fine radiating pine needles per tuft
      const sprays = 6 + Math.floor(rand() * 4);
      for (let s = 0; s < sprays; s++) {
        const na = (s / sprays) * Math.PI * 2 + (rand() - 0.5) * 0.5;
        const nl = 7 + rand() * 12;
        pCtx.beginPath();
        pCtx.moveTo(cx, cy);
        pCtx.lineTo(cx + Math.cos(na) * nl, cy + Math.sin(na) * nl * 0.82);
        pCtx.stroke();
      }
    }
  }

  // ---------- 2. Coastal Saw Palmetto & Live Oak Scrub Thicket ----------
  const [scrubC, sCtx] = makeCanvas(S, S);
  sCtx.clearRect(0, 0, S, S);
  sCtx.lineCap = 'round';

  // Ground-hugging dark interior base mass (zero floating gap at y = 512!)
  for (let i = 0; i < 420; i++) {
    const f = rand();
    const ang = Math.PI + rand() * Math.PI; // upper dome arching from ground
    const rx = (S * 0.44) * Math.pow(f, 0.55);
    const ry = (S * 0.62) * Math.pow(f, 0.62);
    const cx = S * 0.5 + Math.cos(ang) * rx;
    const cy = S * 0.98 + Math.sin(ang) * ry;
    const topFactor = Math.max(0, Math.min(1, 1 - cy / S));
    const v = Math.max(0.24, Math.min(1.0, 0.36 + topFactor * 0.72 + (rand() - 0.5) * 0.24));
    const r = Math.round(176 * v + rand() * 12);
    const g = Math.round(216 * v + rand() * 16);
    const b = Math.round(154 * v + rand() * 10);

    // Radiating feathery saw-palmetto fan fronds & scrub leaf clusters
    sCtx.strokeStyle = `rgb(${r}, ${g}, ${b})`;
    sCtx.lineWidth = 2.2 + rand() * 2.4;
    const blades = 5 + Math.floor(rand() * 5);
    const baseA = Math.atan2(cy - S * 0.98, cx - S * 0.5);
    for (let k = 0; k < blades; k++) {
      const ba = baseA + (k / Math.max(1, blades - 1) - 0.5) * 1.45 + (rand() - 0.5) * 0.25;
      const bl = 12 + rand() * 22;
      sCtx.beginPath();
      sCtx.moveTo(cx, cy);
      sCtx.lineTo(cx + Math.cos(ba) * bl, cy + Math.sin(ba) * bl);
      sCtx.stroke();
    }
  }

  const pineMap = configureTex(pineC, true);
  const scrubMap = configureTex(scrubC, true);
  cachedFloridaFoliage = { pineMap, scrubMap };
  return cachedFloridaFoliage;
}

/**
 * High-Detail Tileable Weathered Concrete & Asphalt Apron PBR Maps (for LZ-1 Skirt, Road & Hop Pad)
 */
export function getConcreteApronPbrTextures(): PbrTextureSet {
  if (cachedConcreteApron) return cachedConcreteApron;

  const S = 512;
  const [albedoC, aCtx] = makeCanvas(S, S);
  const [roughC, rCtx] = makeCanvas(S, S);
  const [bumpC, bCtx] = makeCanvas(S, S);

  const aImg = aCtx.createImageData(S, S);
  const rImg = rCtx.createImageData(S, S);
  const bImg = bCtx.createImageData(S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const bd = bImg.data;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // Seamless tileable period via trig mapping
      const ax = (x / S) * Math.PI * 2;
      const ay = (y / S) * Math.PI * 2;
      const n1 = fbm2D(Math.cos(ax) * 2.2 + 5.0, Math.sin(ax) * 2.2 + Math.cos(ay) * 2.2 + 5.0, 3);
      const n2 = fbm2D(Math.sin(ay) * 5.0 + 11.0, Math.cos(ax) * 5.0 + 3.0, 2);
      const grit = hash2(x, y) - 0.5;
      const base = 52 + (n1 - 0.5) * 22 + (n2 - 0.5) * 14 + grit * 18;
      const idx = (y * S + x) * 4;
      ad[idx] = Math.max(0, Math.min(255, Math.round(base + 2)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(base + 1)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(base)));
      ad[idx + 3] = 255;

      const rv = Math.max(150, Math.min(248, Math.round(212 + (n1 - 0.5) * 38 + grit * 22)));
      rd[idx] = rv;
      rd[idx + 1] = rv;
      rd[idx + 2] = rv;
      rd[idx + 3] = 255;

      const bv = Math.max(0, Math.min(255, Math.round(128 + (n2 - 0.5) * 34 + grit * 32)));
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  cachedConcreteApron = {
    map: configureTex(albedoC, true, 4, 4),
    roughnessMap: configureTex(roughC, false, 4, 4),
    bumpMap: configureTex(bumpC, false, 4, 4),
  };
  return cachedConcreteApron;
}

/**
 * Aerospace Carbon-Fiber Composite + Re-Entry Soot PBR Maps for Falcon 9 Landing Legs (512 x 512)
 * - Diagonal 2x2 twill carbon weave micro-texture, panel seams, thermal scorch near base/tip
 */
export function getCarbonLegPbrTextures(): PbrTextureSet {
  if (cachedCarbonLeg) return cachedCarbonLeg;

  const S = 512;
  const [albedoC, aCtx] = makeCanvas(S, S);
  const [roughC, rCtx] = makeCanvas(S, S);
  const [bumpC, bCtx] = makeCanvas(S, S);

  const aImg = aCtx.createImageData(S, S);
  const rImg = rCtx.createImageData(S, S);
  const bImg = bCtx.createImageData(S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const bd = bImg.data;

  for (let y = 0; y < S; y++) {
    const v = y / S; // 0 = base hinge, 1 = leg tip
    // Subtle thermal scorch / exhaust soot streaks near hinge & outer tip
    const endScorch = Math.pow(Math.max(0, 1 - v * 2.8), 1.8) * 0.45 + Math.pow(Math.max(0, (v - 0.72) / 0.28), 1.7) * 0.35;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // 2x2 diagonal carbon twill micro-weave pattern
      const phase = ((x >> 1) + (y >> 1)) & 3;
      const weave = phase < 2 ? 1.0 : -1.0;
      const n1 = fbm2D(u * 6.5 + 2.1, v * 8.0 + 4.3, 3);
      const streak = fbm2D(u * 14.0 + 9.2, v * 3.2, 3);
      const grain = hash2(x, y) - 0.5;

      // Subtle aerodynamic splice seams along the leg fairing
      const seam =
        Math.abs(v - 0.33) < 0.005 || Math.abs(v - 0.67) < 0.005 || Math.abs(u - 0.5) < 0.004 ? -9 : 0;

      const base = 31 + weave * 3.8 + (n1 - 0.5) * 11 + (streak - 0.5) * 8 - endScorch * 10 + seam + grain * 4;
      const idx = (y * S + x) * 4;
      // Slightly warm charcoal-graphite carbon tone (just like flown Block 5 legs in sunlight)
      ad[idx] = Math.max(10, Math.min(82, Math.round(base + 2)));
      ad[idx + 1] = Math.max(10, Math.min(82, Math.round(base + 1)));
      ad[idx + 2] = Math.max(11, Math.min(86, Math.round(base + 2)));
      ad[idx + 3] = 255;

      // Satin carbon finish (roughness ~0.40) roughened by matte soot (~0.78)
      const rv = Math.max(76, Math.min(238, Math.round(108 + weave * 10 + endScorch * 92 + (n1 - 0.5) * 34)));
      rd[idx] = rv;
      rd[idx + 1] = rv;
      rd[idx + 2] = rv;
      rd[idx + 3] = 255;

      const bv = Math.max(40, Math.min(220, Math.round(128 + weave * 16 + seam * 3 + grain * 10)));
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  cachedCarbonLeg = {
    map: configureTex(albedoC, true),
    roughnessMap: configureTex(roughC, false),
    bumpMap: configureTex(bumpC, false),
  };
  return cachedCarbonLeg;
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

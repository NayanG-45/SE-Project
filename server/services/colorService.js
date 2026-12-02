/**
 * NarcoTest Vision (NTV) — Server-Side Authoritative Colorimetry Service
 *
 * Implements:
 * 1. Base64 JPEG decoding via jpeg-js and centered 100x100 ROI extraction
 * 2. Quality Gate (luminance mean and std-dev checks)
 * 3. White-reference illumination normalization (Frame 1 neutral baseline -> Frames 2 & 3)
 * 4. Full standard CIEDE2000 (Delta E 2000) perceptual distance
 * 5. Anti-framing guards & centroid ambiguity guard
 */

const jpeg = require('jpeg-js');

const ROI_SIZE = 100;
const DELTA_E_NO_REACTION_THRESHOLD = 10.0;
const DELTA_E_PRECONTAM_THRESHOLD = 30.0;
const DELTA_E_INSTANT_SWAP_PRE_THRESHOLD = 30.0;
const DELTA_E_MATCH_MAX_THRESHOLD = 40.0;
const DELTA_E_AMBIGUITY_GAP_THRESHOLD = 10.0;

const REAGENT_CENTROIDS = [
  {
    name: 'Marquis — Purple/Violet',
    targetLab: { L: 30, a: 45, b: -45 },
    label: 'PRESUMPTIVE POSITIVE: OPIATE CLASS (MARQUIS PURPLE)'
  },
  {
    name: 'Marquis — Orange/Brown',
    targetLab: { L: 55, a: 40, b: 55 },
    label: 'PRESUMPTIVE POSITIVE: AMPHETAMINE CLASS (MARQUIS ORANGE)'
  },
  {
    name: 'Scott — Turquoise/Blue',
    targetLab: { L: 45, a: -10, b: -45 },
    label: 'PRESUMPTIVE POSITIVE: COCAINE CLASS (SCOTT BLUE)'
  },
  {
    name: 'Mecke — Blue-Green',
    targetLab: { L: 40, a: -35, b: 15 },
    label: 'PRESUMPTIVE POSITIVE: OPIATE/HEROIN CLASS (MECKE GREEN)'
  }
];

/**
 * Decodes a data:image/jpeg;base64,... string and extracts the centered ROI.
 *
 * @param {string} dataUrl
 * @param {number} roiSize
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
function decodeBase64JpegROI(dataUrl, roiSize = ROI_SIZE) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
    throw new Error('Image must be a valid data:image/jpeg;base64, payload');
  }

  const base64Body = dataUrl.slice('data:image/jpeg;base64,'.length).trim();
  if (!base64Body) {
    throw new Error('Empty Base64 JPEG payload');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  const decoded = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });

  if (!decoded || !decoded.width || !decoded.height || !decoded.data) {
    throw new Error('Failed to decode JPEG pixel buffer');
  }

  const { width, height, data } = decoded;
  const size = Math.min(roiSize, width, height);
  if (size <= 0) {
    throw new Error('Decoded JPEG has invalid dimensions');
  }

  const startX = Math.max(0, Math.floor((width - size) / 2));
  const startY = Math.max(0, Math.floor((height - size) / 2));
  const roiData = new Uint8Array(size * size * 4);

  let outIdx = 0;
  for (let y = 0; y < size; y++) {
    const srcRowStart = ((startY + y) * width + startX) * 4;
    for (let x = 0; x < size; x++) {
      const srcIdx = srcRowStart + x * 4;
      roiData[outIdx++] = data[srcIdx];
      roiData[outIdx++] = data[srcIdx + 1];
      roiData[outIdx++] = data[srcIdx + 2];
      roiData[outIdx++] = data[srcIdx + 3];
    }
  }

  return { width: size, height: size, data: roiData };
}

/**
 * Evaluates relative luminance Quality Gate on an ROI buffer.
 *
 * @param {{ data: Uint8Array|Uint8ClampedArray }} roi
 * @returns {{ valid: boolean, reason?: string, mu_Y: number, sigma_Y: number }}
 */
function evaluateQualityGate(roi) {
  const data = roi && roi.data;
  const numPixels = data ? data.length / 4 : 0;

  if (numPixels === 0) {
    return { valid: false, reason: 'Empty ROI pixel data', mu_Y: 0, sigma_Y: 0 };
  }

  let sumY = 0;
  const luminances = new Float32Array(numPixels);

  for (let i = 0; i < numPixels; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luminances[i] = y;
    sumY += y;
  }

  const mu_Y = sumY / numPixels;

  let varianceSum = 0;
  for (let i = 0; i < numPixels; i++) {
    const diff = luminances[i] - mu_Y;
    varianceSum += diff * diff;
  }
  const sigma_Y = Math.sqrt(varianceSum / numPixels);

  if (mu_Y < 25.0) {
    return { valid: false, reason: 'Dark / Covered Lens Detected (mean luminance < 25)', mu_Y, sigma_Y };
  }
  if (mu_Y > 248.0) {
    return { valid: false, reason: 'Overexposed / Severe Glare Detected (mean luminance > 248)', mu_Y, sigma_Y };
  }
  if (sigma_Y < 1.5) {
    return { valid: false, reason: 'Flat / Solid Blank Frame Detected (luminance std dev < 1.5)', mu_Y, sigma_Y };
  }

  return { valid: true, mu_Y, sigma_Y };
}

/**
 * Computes average RGB of an ROI, optionally applying per-channel illumination gains.
 *
 * @param {{ data: Uint8Array|Uint8ClampedArray }} roi
 * @param {{ rGain: number, gGain: number, bGain: number }|null} gains
 * @returns {{ r: number, g: number, b: number }}
 */
function computeAverageRGB(roi, gains = null) {
  const data = roi.data;
  const numPixels = data.length / 4;
  if (numPixels === 0) return { r: 0, g: 0, b: 0 };

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  if (gains) {
    const { rGain, gGain, bGain } = gains;
    for (let i = 0; i < numPixels; i++) {
      sumR += Math.max(0, Math.min(255, data[i * 4] * rGain));
      sumG += Math.max(0, Math.min(255, data[i * 4 + 1] * gGain));
      sumB += Math.max(0, Math.min(255, data[i * 4 + 2] * bGain));
    }
  } else {
    for (let i = 0; i < numPixels; i++) {
      sumR += data[i * 4];
      sumG += data[i * 4 + 1];
      sumB += data[i * 4 + 2];
    }
  }

  return {
    r: sumR / numPixels,
    g: sumG / numPixels,
    b: sumB / numPixels
  };
}

/**
 * Converts sRGB [0, 255] to CIE L*a*b* (D65 standard illuminant).
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {{ L: number, a: number, b: number }}
 */
function rgbToCielab(r, g, b) {
  const cLin = (c) => {
    const norm = Math.max(0, Math.min(255, c)) / 255.0;
    return norm <= 0.04045 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
  };

  const rLin = cLin(r);
  const gLin = cLin(g);
  const bLin = cLin(b);

  const X = 0.4124564 * rLin + 0.3575761 * gLin + 0.1804375 * bLin;
  const Y = 0.2126729 * rLin + 0.7151522 * gLin + 0.0721750 * bLin;
  const Z = 0.0193339 * rLin + 0.1191920 * gLin + 0.9503041 * bLin;

  const Xn = 0.95047;
  const Yn = 1.00000;
  const Zn = 1.08883;

  const epsilon = 0.008856;
  const kappa = 903.3;

  const f = (t) => (t > epsilon ? Math.cbrt(t) : (kappa * t + 16.0) / 116.0);

  const fx = f(X / Xn);
  const fy = f(Y / Yn);
  const fz = f(Z / Zn);

  return {
    L: 116.0 * fy - 16.0,
    a: 500.0 * (fx - fy),
    b: 200.0 * (fy - fz)
  };
}

/**
 * Computes full standard CIEDE2000 (Delta E 2000) color difference (kL = kC = kH = 1).
 *
 * @param {{ L: number, a: number, b: number }} lab1
 * @param {{ L: number, a: number, b: number }} lab2
 * @returns {number}
 */
function computeDeltaE2000(lab1, lab2) {
  const L1 = lab1.L;
  const a1 = lab1.a;
  const b1 = lab1.b;
  const L2 = lab2.L;
  const a2 = lab2.a;
  const b2 = lab2.b;

  const deg2rad = (deg) => (deg * Math.PI) / 180.0;
  const rad2deg = (rad) => (rad * 180.0) / Math.PI;
  const pow25_7 = 6103515625.0; // 25^7

  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = (C1 + C2) / 2.0;

  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1.0 - Math.sqrt(Cbar7 / (Cbar7 + pow25_7)));

  const a1Prime = (1.0 + G) * a1;
  const a2Prime = (1.0 + G) * a2;

  const C1Prime = Math.sqrt(a1Prime * a1Prime + b1 * b1);
  const C2Prime = Math.sqrt(a2Prime * a2Prime + b2 * b2);

  const computeHuePrime = (bVal, aPrimeVal, cPrimeVal) => {
    if (cPrimeVal === 0) return 0;
    const deg = rad2deg(Math.atan2(bVal, aPrimeVal));
    return deg >= 0 ? deg : deg + 360.0;
  };

  const h1Prime = computeHuePrime(b1, a1Prime, C1Prime);
  const h2Prime = computeHuePrime(b2, a2Prime, C2Prime);

  const deltaLPrime = L2 - L1;
  const deltaCPrime = C2Prime - C1Prime;

  let deltahPrime = 0;
  if (C1Prime * C2Prime !== 0) {
    const diff = h2Prime - h1Prime;
    if (Math.abs(diff) <= 180.0) {
      deltahPrime = diff;
    } else if (diff > 180.0) {
      deltahPrime = diff - 360.0;
    } else {
      deltahPrime = diff + 360.0;
    }
  }

  const deltaHPrime = 2.0 * Math.sqrt(C1Prime * C2Prime) * Math.sin(deg2rad(deltahPrime / 2.0));

  const LbarPrime = (L1 + L2) / 2.0;
  const CbarPrime = (C1Prime + C2Prime) / 2.0;

  let hbarPrime = h1Prime + h2Prime;
  if (C1Prime * C2Prime !== 0) {
    if (Math.abs(h1Prime - h2Prime) <= 180.0) {
      hbarPrime = (h1Prime + h2Prime) / 2.0;
    } else if (h1Prime + h2Prime < 360.0) {
      hbarPrime = (h1Prime + h2Prime + 360.0) / 2.0;
    } else {
      hbarPrime = (h1Prime + h2Prime - 360.0) / 2.0;
    }
  }

  const T =
    1.0 -
    0.17 * Math.cos(deg2rad(hbarPrime - 30.0)) +
    0.24 * Math.cos(deg2rad(2.0 * hbarPrime)) +
    0.32 * Math.cos(deg2rad(3.0 * hbarPrime + 6.0)) -
    0.20 * Math.cos(deg2rad(4.0 * hbarPrime - 63.0));

  const deltaTheta = 30.0 * Math.exp(-Math.pow((hbarPrime - 275.0) / 25.0, 2));
  const CbarPrime7 = Math.pow(CbarPrime, 7);
  const RC = 2.0 * Math.sqrt(CbarPrime7 / (CbarPrime7 + pow25_7));

  const LbarMinus50Sq = Math.pow(LbarPrime - 50.0, 2);
  const SL = 1.0 + (0.015 * LbarMinus50Sq) / Math.sqrt(20.0 + LbarMinus50Sq);
  const SC = 1.0 + 0.045 * CbarPrime;
  const SH = 1.0 + 0.015 * CbarPrime * T;
  const RT = -Math.sin(deg2rad(2.0 * deltaTheta)) * RC;

  const termL = deltaLPrime / SL;
  const termC = deltaCPrime / SC;
  const termH = deltaHPrime / SH;

  const sumSq = termL * termL + termC * termC + termH * termH + RT * termC * termH;
  return Math.sqrt(Math.max(0, sumSq));
}

/**
 * Evaluates 3 ROI buffers using white-reference normalization, CIEDE2000, and anti-framing guards.
 *
 * @param {{ data: Uint8Array|Uint8ClampedArray }} roi1
 * @param {{ data: Uint8Array|Uint8ClampedArray }} roi2
 * @param {{ data: Uint8Array|Uint8ClampedArray }} roi3
 */
function evaluateThreeFrameROIs(roi1, roi2, roi3) {
  const qg1 = evaluateQualityGate(roi1);
  if (!qg1.valid) return { valid: false, reason: `Frame 1: ${qg1.reason}` };

  const qg2 = evaluateQualityGate(roi2);
  if (!qg2.valid) return { valid: false, reason: `Frame 2: ${qg2.reason}` };

  const qg3 = evaluateQualityGate(roi3);
  if (!qg3.valid) return { valid: false, reason: `Frame 3: ${qg3.reason}` };

  const rgb1 = computeAverageRGB(roi1);
  const lab1 = rgbToCielab(rgb1.r, rgb1.g, rgb1.b);
  const chroma1 = Math.sqrt(lab1.a * lab1.a + lab1.b * lab1.b);

  let gains = null;
  let calibration_applied = 0;

  if (lab1.L > 65.0 && chroma1 < 18.0) {
    const clampGain = (g) => Math.max(0.75, Math.min(1.35, g));
    gains = {
      rGain: clampGain(240.0 / Math.max(1.0, rgb1.r)),
      gGain: clampGain(240.0 / Math.max(1.0, rgb1.g)),
      bGain: clampGain(240.0 / Math.max(1.0, rgb1.b))
    };
    calibration_applied = 1;
  }

  const rgb2 = computeAverageRGB(roi2, gains);
  const rgb3 = computeAverageRGB(roi3, gains);

  const lab2 = rgbToCielab(rgb2.r, rgb2.g, rgb2.b);
  const lab3 = rgbToCielab(rgb3.r, rgb3.g, rgb3.b);

  const delta_e_pre = computeDeltaE2000(lab1, lab2);
  const delta_e = computeDeltaE2000(lab2, lab3);

  // Guard 1: Pre-Contaminated Baseline (Frame 1 within <= 30.0 of any centroid)
  let contaminatedCentroid = null;
  let minContaminatedDist = Infinity;
  for (const centroid of REAGENT_CENTROIDS) {
    const dist = computeDeltaE2000(lab1, centroid.targetLab);
    if (dist <= DELTA_E_PRECONTAM_THRESHOLD && dist < minContaminatedDist) {
      minContaminatedDist = dist;
      contaminatedCentroid = centroid;
    }
  }

  if (contaminatedCentroid) {
    return {
      valid: true,
      delta_e_pre: Number(delta_e_pre.toFixed(4)),
      delta_e: Number(delta_e.toFixed(4)),
      matched_result: 'SUSPECTED FRAMING: PRE-CONTAMINATED BASELINE',
      centroid_distance: null,
      calibration_applied,
      lab1,
      lab2,
      lab3
    };
  }

  // Guard 2: Instant Swap (delta_e_pre > 30.0 AND delta_e < 10.0)
  if (delta_e_pre > DELTA_E_INSTANT_SWAP_PRE_THRESHOLD && delta_e < DELTA_E_NO_REACTION_THRESHOLD) {
    return {
      valid: true,
      delta_e_pre: Number(delta_e_pre.toFixed(4)),
      delta_e: Number(delta_e.toFixed(4)),
      matched_result: 'SUSPECTED FRAMING: INSTANT SWAP / NO REACTION CURVE',
      centroid_distance: null,
      calibration_applied,
      lab1,
      lab2,
      lab3
    };
  }

  // No-Reaction Gate (delta_e < 10.0)
  if (delta_e < DELTA_E_NO_REACTION_THRESHOLD) {
    return {
      valid: true,
      delta_e_pre: Number(delta_e_pre.toFixed(4)),
      delta_e: Number(delta_e.toFixed(4)),
      matched_result: 'NEGATIVE: NO SIGNIFICANT REACTION',
      centroid_distance: null,
      calibration_applied,
      lab1,
      lab2,
      lab3
    };
  }

  // Centroid Match + Ambiguity Guard
  const ranked = REAGENT_CENTROIDS
    .map((centroid) => ({
      ...centroid,
      distance: computeDeltaE2000(lab3, centroid.targetLab)
    }))
    .sort((a, b) => a.distance - b.distance);

  const best = ranked[0];
  const secondBest = ranked[1];

  let matched_result;
  let centroid_distance = Number(best.distance.toFixed(4));

  if (best.distance <= DELTA_E_MATCH_MAX_THRESHOLD && (secondBest.distance - best.distance) < DELTA_E_AMBIGUITY_GAP_THRESHOLD) {
    matched_result = 'INCONCLUSIVE: AMBIGUOUS COLOR SHIFT';
  } else if (best.distance <= DELTA_E_MATCH_MAX_THRESHOLD) {
    matched_result = best.label;
  } else {
    matched_result = 'INCONCLUSIVE: UNRECOGNIZED COLOR SHIFT';
  }

  return {
    valid: true,
    delta_e_pre: Number(delta_e_pre.toFixed(4)),
    delta_e: Number(delta_e.toFixed(4)),
    matched_result,
    centroid_distance,
    calibration_applied,
    lab1,
    lab2,
    lab3
  };
}

/**
 * Authoritative server-side pipeline from 3 Base64 JPEG data URLs.
 *
 * @param {string} frame1DataUrl
 * @param {string} frame2DataUrl
 * @param {string} frame3DataUrl
 */
function analyzeThreeFramesFromJpegs(frame1DataUrl, frame2DataUrl, frame3DataUrl) {
  const roi1 = decodeBase64JpegROI(frame1DataUrl, ROI_SIZE);
  const roi2 = decodeBase64JpegROI(frame2DataUrl, ROI_SIZE);
  const roi3 = decodeBase64JpegROI(frame3DataUrl, ROI_SIZE);
  return evaluateThreeFrameROIs(roi1, roi2, roi3);
}

module.exports = {
  ROI_SIZE,
  REAGENT_CENTROIDS,
  decodeBase64JpegROI,
  evaluateQualityGate,
  computeAverageRGB,
  rgbToCielab,
  computeDeltaE2000,
  evaluateThreeFrameROIs,
  analyzeThreeFramesFromJpegs
};

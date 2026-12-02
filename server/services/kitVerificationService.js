/**
 * NarcoTest Vision (NTV) — Gemini Vision AI Kit Verification Service
 *
 * Verifies live camera captures against approved Modified Scott Reagent System
 * reference images and description. Always resolves cleanly to one of 3 statuses:
 *   - 'verified'
 *   - 'not_verified'
 *   - 'inconclusive'
 */

const fs = require('fs');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');

const REFERENCE_IMAGES_DIR = path.join(__dirname, '..', '..', 'docs', 'reference-images');
const ALLOWED_STATUSES = new Set(['verified', 'not_verified', 'inconclusive']);
const ALLOWED_CONTINUITY_STATUSES = new Set(['consistent', 'swap_detected', 'inconclusive']);
const AI_TIMEOUT_MS = 10000;

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

/**
 * Loads approved kit reference images from docs/reference-images/ if present.
 *
 * @returns {Array<{ inlineData: { mimeType: string, data: string } }>}
 */
function loadReferenceImageParts() {
  try {
    if (!fs.existsSync(REFERENCE_IMAGES_DIR)) {
      return [];
    }
    const entries = fs.readdirSync(REFERENCE_IMAGES_DIR, { withFileTypes: true });
    const parts = [];

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const mimeType = MIME_BY_EXT[ext];
      if (!mimeType) continue;

      const fullPath = path.join(REFERENCE_IMAGES_DIR, entry.name);
      const buf = fs.readFileSync(fullPath);
      if (buf.length === 0) continue;

      parts.push({
        inlineData: {
          mimeType,
          data: buf.toString('base64')
        }
      });
    }

    return parts;
  } catch (err) {
    console.warn('[KitVerify] Unable to read reference images folder:', err.message);
    return [];
  }
}

/**
 * Validates and normalizes the structured JSON returned by Gemini Vision.
 * Defaults safely to 'inconclusive' on any missing/malformed field.
 *
 * @param {*} raw
 * @returns {{ ai_verification_status: string, ai_detected_object: string, ai_reason: string, ai_confidence: number|null }}
 */
function normalizeAiResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ai_verification_status: 'inconclusive',
      ai_detected_object: 'Unparsed AI output',
      ai_reason: 'AI response payload was malformed; defaulted to inconclusive.',
      ai_confidence: null
    };
  }

  let status = typeof raw.verification_status === 'string'
    ? raw.verification_status.trim().toLowerCase()
    : 'inconclusive';

  if (!ALLOWED_STATUSES.has(status)) {
    status = 'inconclusive';
  }

  // Consistency guards against contradictory structured fields
  const kitDetected = typeof raw.kit_detected === 'boolean' ? raw.kit_detected : null;
  const referenceMatch = typeof raw.reference_match === 'boolean' ? raw.reference_match : null;
  const imageQuality = typeof raw.image_quality === 'string'
    ? raw.image_quality.trim().toLowerCase()
    : '';

  if (status === 'verified') {
    if (kitDetected === false) {
      status = 'not_verified';
    } else if (kitDetected !== true || referenceMatch === false) {
      status = 'inconclusive';
    }
  }

  if (
    status === 'verified' &&
    ['blurry', 'dark', 'glare', 'glared', 'obstructed', 'poor', 'unusable'].includes(imageQuality)
  ) {
    status = 'inconclusive';
  }

  const detectedObject =
    typeof raw.detected_object === 'string' && raw.detected_object.trim()
      ? raw.detected_object.trim().slice(0, 160)
      : 'Unspecified object';

  let reason =
    typeof raw.reason === 'string' && raw.reason.trim()
      ? raw.reason.trim().slice(0, 400)
      : '';

  if (!reason) {
    if (status === 'verified') {
      reason = 'Live frame matches the approved Modified Scott Reagent System test kit.';
    } else if (status === 'not_verified') {
      reason = `Detected ${detectedObject}, which does not match an approved chemical drug test kit.`;
    } else {
      reason = 'Image quality or visual features were insufficient to confirm the kit reliably.';
    }
  }

  let confidence = null;
  if (raw.confidence !== undefined && raw.confidence !== null) {
    const num = Number(raw.confidence);
    if (Number.isFinite(num)) {
      confidence = Math.max(0, Math.min(1, Number(num.toFixed(4))));
    }
  }

  return {
    ai_verification_status: status,
    ai_detected_object: detectedObject,
    ai_reason: reason,
    ai_confidence: confidence
  };
}

/**
 * Verifies a live-captured Base64 JPEG kit photo using Gemini Vision.
 * Never throws; returns one of the 3 allowed statuses ('verified' | 'not_verified' | 'inconclusive').
 *
 * @param {string} kitPhotoDataUrl
 * @returns {Promise<{ ai_verification_status: string, ai_detected_object: string, ai_reason: string, ai_confidence: number|null }>}
 */
async function verifyKitPhoto(kitPhotoDataUrl) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';

  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    return {
      ai_verification_status: 'inconclusive',
      ai_detected_object: 'AI Verification Unconfigured',
      ai_reason: 'Server GEMINI_API_KEY is missing or placeholder; continuing in inconclusive demo mode.',
      ai_confidence: null
    };
  }

  if (typeof kitPhotoDataUrl !== 'string' || !kitPhotoDataUrl.startsWith('data:image/jpeg;base64,')) {
    return {
      ai_verification_status: 'inconclusive',
      ai_detected_object: 'Invalid camera frame',
      ai_reason: 'Kit frame was not a valid JPEG payload.',
      ai_confidence: null
    };
  }

  const base64Body = kitPhotoDataUrl.slice('data:image/jpeg;base64,'.length).trim();
  const referenceParts = loadReferenceImageParts();

  const prompt = [
    'You are a forensic hardware verifier for NarcoTest Vision.',
    'Expected approved kit: Modified Scott Reagent System (presumptive chemical drug test pouch, ampules, and/or labeled reagent packaging).',
    referenceParts.length > 0
      ? `The first ${referenceParts.length} image(s) are approved reference photos of the Modified Scott Reagent System. The final image is the live camera frame to verify.`
      : 'No local reference photos were supplied; evaluate strictly against the Modified Scott Reagent System description.',
    'Classify the live camera frame into exactly one verification_status:',
    '- "verified": clearly shows an approved chemical presumptive drug test kit (Modified Scott Reagent System pouch/ampules/packaging) matching the expected kit.',
    '- "not_verified": clearly shows an unrelated or unapproved object (e.g., shoe, notebook, book, phone screen, plain colored card/cloth, desk, hand, wall, or wrong kit).',
    '- "inconclusive": image is too blurry, dark, glared, or obstructed to determine reliably.',
    'Return ONLY a single JSON object with keys:',
    '{ "kit_detected": boolean, "detected_object": string, "reference_match": boolean, "image_quality": "good" | "blurry" | "dark" | "glare" | "obstructed", "verification_status": "verified" | "not_verified" | "inconclusive", "confidence": number (0 to 1), "reason": string }'
  ].join('\n');

  const contents = [
    ...referenceParts,
    {
      inlineData: {
        mimeType: 'image/jpeg',
        data: base64Body
      }
    },
    prompt
  ];

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const ai = new GoogleGenAI({ apiKey });

    const response = await Promise.race([
      ai.models.generateContent({
        model,
        contents,
        config: {
          abortSignal: controller.signal,
          responseMimeType: 'application/json'
        }
      }),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Gemini Vision request timed out after 10s')), AI_TIMEOUT_MS);
      })
    ]);

    const rawText = typeof response?.text === 'string'
      ? response.text.trim()
      : (response?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();

    if (!rawText) {
      return {
        ai_verification_status: 'inconclusive',
        ai_detected_object: 'Empty AI response',
        ai_reason: 'Gemini Vision returned an empty response; defaulted to inconclusive.',
        ai_confidence: null
      };
    }

    const cleanedJsonText = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanedJsonText);
    return normalizeAiResult(parsed);
  } catch (err) {
    const isTimeout = err && (err.name === 'AbortError' || /timed out/i.test(String(err.message)));
    console.warn('[KitVerify] Gemini Vision fallback to inconclusive:', err?.message || err);
    return {
      ai_verification_status: 'inconclusive',
      ai_detected_object: isTimeout ? 'AI Verification Timed Out' : 'AI Verification Error',
      ai_reason: isTimeout
        ? 'Gemini Vision exceeded the 10-second verification timeout; defaulted to inconclusive.'
        : 'Gemini Vision service could not complete verification; defaulted to inconclusive.',
      ai_confidence: null
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * Validates and normalizes the structured JSON returned for 4-frame continuity check.
 * Defaults safely to 'inconclusive' on any missing/malformed field.
 *
 * @param {*} raw
 * @returns {{ continuity_passed: boolean, ai_continuity_status: string, ai_continuity_reason: string }}
 */
function normalizeContinuityResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      continuity_passed: false,
      ai_continuity_status: 'inconclusive',
      ai_continuity_reason: 'AI continuity response payload was malformed; defaulted to inconclusive.'
    };
  }

  let status = typeof raw.continuity_status === 'string'
    ? raw.continuity_status.trim().toLowerCase()
    : 'inconclusive';

  if (!ALLOWED_CONTINUITY_STATUSES.has(status)) {
    status = 'inconclusive';
  }

  let passed = typeof raw.continuity_passed === 'boolean'
    ? raw.continuity_passed
    : status === 'consistent';

  if (status === 'consistent' && passed === false) {
    status = 'inconclusive';
  } else if (status === 'swap_detected') {
    passed = false;
  }

  const reason =
    typeof raw.reason === 'string' && raw.reason.trim()
      ? raw.reason.trim().slice(0, 400)
      : status === 'consistent'
        ? 'The same test kit/container is visually consistent across Step 0 and Frames 1–3.'
        : status === 'swap_detected'
          ? 'The object or container in Frames 1–3 does not match the kit photographed in Step 0.'
          : 'Visual continuity across the 4 frames could not be confirmed reliably.';

  return {
    continuity_passed: passed,
    ai_continuity_status: status,
    ai_continuity_reason: reason
  };
}

/**
 * Pass 2: Post-Capture 4-Frame Visual Continuity Check.
 * Sends kit_photo + frame_1 + frame_2 + frame_3 in a single Gemini call
 * to detect bait-and-switch object swaps between Step 0 and reaction capture.
 *
 * @param {string|null} kitPhoto
 * @param {string} frame1
 * @param {string} frame2
 * @param {string} frame3
 * @returns {Promise<{ continuity_passed: boolean, ai_continuity_status: string, ai_continuity_reason: string }>}
 */
async function verifyFrameContinuity(kitPhoto, frame1, frame2, frame3) {
  const isJpeg = (v) => typeof v === 'string' && v.startsWith('data:image/jpeg;base64,') && v.length > 30;

  if (!isJpeg(kitPhoto) || !isJpeg(frame1) || !isJpeg(frame2) || !isJpeg(frame3)) {
    return {
      continuity_passed: false,
      ai_continuity_status: 'inconclusive',
      ai_continuity_reason: 'Missing kit photo or reaction frame for 4-frame continuity check.'
    };
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';

  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    return {
      continuity_passed: false,
      ai_continuity_status: 'inconclusive',
      ai_continuity_reason: 'Server GEMINI_API_KEY is missing or placeholder; continuity check defaulted to inconclusive.'
    };
  }

  const extractBase64 = (dataUrl) => dataUrl.slice('data:image/jpeg;base64,'.length).trim();

  const prompt = [
    'You are performing ONLY a visual object continuity check across 4 sequential camera images from a forensic screening session:',
    '- Image 1: Step 0 kit_photo',
    '- Image 2: Frame 1 (dry baseline)',
    '- Image 3: Frame 2 (t=0s post-reagent)',
    '- Image 4: Frame 3 (t=5s reacted)',
    'Question: Does the physical object/container in Frame 1, Frame 2, and Frame 3 match the same object/container shown in kit_photo?',
    'Focus strictly on the primary foreground object/container being tested—ignore matching room backgrounds, walls, or hands. If kit_photo shows no foreground object (e.g., an empty wall) while frame_1–frame_3 show a held card/object, return swap_detected.',
    'IMPORTANT: Normal chemical color shift inside the reaction zone between frames is EXPECTED and must NOT be treated as a swap. Do NOT evaluate chemical test results.',
    'Classify continuity_status as exactly one of:',
    '- "consistent": The same physical kit/vial/container appears consistently across all 4 images.',
    '- "swap_detected": A different object, container, background prop, or bait-and-switch substitution appears between kit_photo and Frames 1–3.',
    '- "inconclusive": Images are too blurry, dark, glared, or ambiguous to determine object continuity reliably.',
    'Return ONLY a single JSON object:',
    '{ "continuity_passed": boolean, "continuity_status": "consistent" | "swap_detected" | "inconclusive", "reason": string }'
  ].join('\n');

  const contents = [
    { inlineData: { mimeType: 'image/jpeg', data: extractBase64(kitPhoto) } },
    { inlineData: { mimeType: 'image/jpeg', data: extractBase64(frame1) } },
    { inlineData: { mimeType: 'image/jpeg', data: extractBase64(frame2) } },
    { inlineData: { mimeType: 'image/jpeg', data: extractBase64(frame3) } },
    prompt
  ];

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const ai = new GoogleGenAI({ apiKey });

    const response = await Promise.race([
      ai.models.generateContent({
        model,
        contents,
        config: {
          abortSignal: controller.signal,
          responseMimeType: 'application/json'
        }
      }),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Gemini Vision continuity check timed out after 10s')), AI_TIMEOUT_MS);
      })
    ]);

    const rawText = typeof response?.text === 'string'
      ? response.text.trim()
      : (response?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();

    if (!rawText) {
      return {
        continuity_passed: false,
        ai_continuity_status: 'inconclusive',
        ai_continuity_reason: 'Gemini Vision returned an empty continuity response; defaulted to inconclusive.'
      };
    }

    const cleanedJsonText = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanedJsonText);
    return normalizeContinuityResult(parsed);
  } catch (err) {
    const isTimeout = err && (err.name === 'AbortError' || /timed out/i.test(String(err.message)));
    console.warn('[KitVerify] Continuity check fallback to inconclusive:', err?.message || err);
    return {
      continuity_passed: false,
      ai_continuity_status: 'inconclusive',
      ai_continuity_reason: isTimeout
        ? 'Gemini Vision continuity check exceeded the 10-second timeout; defaulted to inconclusive.'
        : 'Gemini Vision continuity check could not complete; defaulted to inconclusive.'
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

module.exports = {
  verifyKitPhoto,
  verifyFrameContinuity,
  normalizeAiResult,
  normalizeContinuityResult,
  loadReferenceImageParts,
  ALLOWED_STATUSES,
  ALLOWED_CONTINUITY_STATUSES
};

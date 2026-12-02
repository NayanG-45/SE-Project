/**
 * NarcoTest Vision (NTV) — Dual-Section Official Forensic Chain-of-Custody Report Engine
 *
 * STRICT RULES:
 * - Zero innerHTML for any DB or AI string; strictly use .textContent.
 * - Deterministic rule-based summary paragraph (zero AI-generated narrative text).
 */

document.addEventListener('DOMContentLoaded', async () => {
  const loadingEl = document.getElementById('report-loading');
  const errorEl = document.getElementById('report-error');
  const errorMessageEl = document.getElementById('report-error-message');
  const sheetEl = document.getElementById('report-sheet');

  // Auto-expand hash drawer when printing to A4 PDF
  window.addEventListener('beforeprint', () => {
    const drawer = document.getElementById('hash-drawer');
    if (drawer) drawer.open = true;
  });

  const urlParams = new URLSearchParams(window.location.search);
  const caseId = urlParams.get('id');

  if (!caseId || !caseId.trim()) {
    showError('Missing Case Identifier (?id=<case_id>) in query parameter.');
    return;
  }

  try {
    const res = await fetch(`/api/evidence/${encodeURIComponent(caseId.trim())}/verify`);

    if (!res.ok) {
      if (res.status === 404) {
        showError(`Evidence record "${caseId}" was not found in the forensic vault (HTTP 404).`);
      } else {
        showError(`Failed to retrieve case record "${caseId}" (HTTP ${res.status}).`);
      }
      return;
    }

    const verificationResult = await res.json();
    const record = verificationResult.record;

    if (!record) {
      showError('Server returned an empty or malformed evidence record.');
      return;
    }

    populateReport(record, verificationResult);

    loadingEl.classList.add('hidden');
    sheetEl.classList.remove('hidden');
  } catch (err) {
    showError(`Network connection failure or server error: ${err.message}`);
  }

  function showError(msg) {
    loadingEl.classList.add('hidden');
    sheetEl.classList.add('hidden');
    errorMessageEl.textContent = msg;
    errorEl.classList.remove('hidden');
  }
});

function populateReport(record, verificationResult) {
  // 1. Top Summary Identifiers
  document.getElementById('report-case-id').textContent = String(record.case_id || '');
  document.getElementById('report-uploaded-by').textContent = String(record.uploaded_by || 'unknown');
  document.getElementById('report-timestamp').textContent = new Date(record.server_timestamp).toUTCString();

  // 2. Cryptographic Integrity & Hash Chain Banner (Strict .textContent)
  const isVerified = verificationResult.status === 'VERIFIED';
  const chainValid = verificationResult.chain_valid !== false;
  const integrityBanner = document.getElementById('integrity-seal-banner');
  const integrityTitle = document.getElementById('integrity-title');
  const integrityDesc = document.getElementById('integrity-desc');
  const tamperComparison = document.getElementById('tamper-hashes-comparison');

  tamperComparison.textContent = '';

  if (isVerified) {
    integrityBanner.className = 'integrity-banner verified';
    integrityTitle.textContent = 'INTEGRITY VERIFIED (GREEN \u2022 CHAIN VALID)';
    integrityDesc.textContent = 'Canonical SHA-256 seal and previous-record hash chain match byte-for-byte.';
    tamperComparison.classList.add('hidden');
  } else {
    integrityBanner.className = 'integrity-banner tampered';
    integrityTitle.textContent = chainValid
      ? 'TAMPERING DETECTED (RED ALERT)'
      : 'TAMPERING DETECTED (RED ALERT \u2022 CHAIN BROKEN)';
    integrityDesc.textContent = !chainValid
      ? 'Hash-chain continuity broken or row signature mismatch! Record linkage does not match preceding block:'
      : 'Cryptographic signature mismatch! Database record has been altered post-commitment:';
    tamperComparison.classList.remove('hidden');

    const makeCompareBox = (labelText, hashVal, colorVar) => {
      const box = document.createElement('div');
      box.className = 'tamper-hash-item';
      const strong = document.createElement('strong');
      strong.textContent = labelText;
      const val = document.createElement('div');
      val.style.marginTop = '2px';
      val.style.color = colorVar;
      val.textContent = String(hashVal || '');
      box.appendChild(strong);
      box.appendChild(val);
      return box;
    };

    tamperComparison.appendChild(
      makeCompareBox('Stored Hash in Vault:', verificationResult.stored_hash, 'var(--warning)')
    );
    tamperComparison.appendChild(
      makeCompareBox('Recomputed Canonical Hash:', verificationResult.computed_hash, 'var(--danger)')
    );
  }

  // 3. Section 1 — AI Test Kit Verification
  const aiStatus = String(record.ai_verification_status || 'inconclusive').toLowerCase();
  const aiCard = document.getElementById('ai-kit-card');
  const aiStatusPill = document.getElementById('ai-status-pill');
  const aiConfidencePill = document.getElementById('ai-confidence-pill');
  const aiHeadline = document.getElementById('ai-headline');
  const aiDetectedEl = document.getElementById('ai-detected-object');
  const aiReasonEl = document.getElementById('ai-reason');
  const kitPhotoImg = document.getElementById('img-kit-photo');
  const kitFallback = document.getElementById('kit-photo-fallback');

  const detectedObjectStr = record.ai_detected_object ? String(record.ai_detected_object) : 'Unspecified object';
  const aiReasonStr = record.ai_reason ? String(record.ai_reason) : 'No additional reason provided.';

  aiDetectedEl.textContent = detectedObjectStr;
  aiReasonEl.textContent = aiReasonStr;

  if (record.ai_confidence !== null && record.ai_confidence !== undefined && Number.isFinite(Number(record.ai_confidence))) {
    aiConfidencePill.textContent = `Confidence: ${(Number(record.ai_confidence) * 100).toFixed(0)}%`;
  } else {
    aiConfidencePill.textContent = '';
  }

  if (aiStatus === 'verified') {
    aiCard.className = 'ai-kit-card ai-verified';
    aiStatusPill.textContent = 'VERIFIED';
    aiHeadline.textContent = 'APPROVED KIT VERIFIED — Matches Modified Scott Reagent System reference.';
  } else if (aiStatus === 'not_verified') {
    aiCard.className = 'ai-kit-card ai-not-verified';
    aiStatusPill.textContent = 'NOT VERIFIED';
    aiHeadline.textContent = `TEST NOT PERFORMED WITH APPROVED KIT — Detected: ${detectedObjectStr}. (Pipeline continued in demo mode; not valid for evidentiary use.)`;
  } else {
    aiCard.className = 'ai-kit-card ai-inconclusive';
    aiStatusPill.textContent = 'INCONCLUSIVE';
    aiHeadline.textContent = `KIT VERIFICATION INCONCLUSIVE — ${aiReasonStr}. (Pipeline continued in demo mode; not valid for evidentiary use.)`;
  }

  if (record.kit_photo && typeof record.kit_photo === 'string' && record.kit_photo.startsWith('data:image/')) {
    kitPhotoImg.src = record.kit_photo;
    kitPhotoImg.classList.remove('hidden');
    kitFallback.classList.add('hidden');
  } else {
    kitPhotoImg.classList.add('hidden');
    kitFallback.classList.remove('hidden');
  }

  // 3b. 4-Frame Continuity Check (Pass 2)
  const continuityStatus = String(record.ai_continuity_status || 'inconclusive').toLowerCase();
  const continuityBadge = document.getElementById('ai-continuity-badge');
  const continuityReasonEl = document.getElementById('ai-continuity-reason');
  const continuityReasonStr = record.ai_continuity_reason ? String(record.ai_continuity_reason) : '';

  if (continuityStatus === 'consistent') {
    continuityBadge.className = 'ai-continuity-pill continuity-consistent';
    continuityBadge.textContent = 'SAME OBJECT CONFIRMED ACROSS ALL FRAMES';
    continuityReasonEl.textContent = '';
    continuityReasonEl.classList.add('hidden');
  } else if (continuityStatus === 'swap_detected') {
    continuityBadge.className = 'ai-continuity-pill continuity-swap';
    continuityBadge.textContent = 'OBJECT SWAP / BAIT-AND-SWITCH DETECTED';
    continuityReasonEl.textContent = continuityReasonStr || 'Object or container changed between Step 0 and reaction capture.';
    continuityReasonEl.classList.remove('hidden');
  } else {
    continuityBadge.className = 'ai-continuity-pill continuity-inconclusive';
    continuityBadge.textContent = 'CONTINUITY INCONCLUSIVE';
    continuityReasonEl.textContent = continuityReasonStr || 'Visual continuity across the 4 frames could not be confirmed.';
    continuityReasonEl.classList.remove('hidden');
  }

  // 4. Section 2 — Deterministic CIEDE2000 Colorimetry Result
  const verdictBanner = document.getElementById('verdict-banner');
  const verdictTitle = document.getElementById('verdict-title');
  const verdictBadge = document.getElementById('verdict-badge');
  const verdictResultText = document.getElementById('verdict-result-text');

  const resultStr = String(record.matched_result || '');
  verdictResultText.textContent = resultStr;

  if (resultStr.includes('SUSPECTED FRAMING')) {
    verdictBanner.className = 'verdict-banner verdict-framing';
    verdictTitle.textContent = 'Anomalous Reaction / Suspected Framing Alert';
    verdictBadge.textContent = 'Tampering Anomaly';
  } else if (resultStr.includes('PRESUMPTIVE POSITIVE')) {
    verdictBanner.className = 'verdict-banner verdict-positive';
    verdictTitle.textContent = 'Presumptive Positive Chemical Identification';
    verdictBadge.textContent = 'Target Match';
  } else if (resultStr.includes('NEGATIVE')) {
    verdictBanner.className = 'verdict-banner verdict-negative';
    verdictTitle.textContent = 'Presumptive Negative Determination';
    verdictBadge.textContent = 'No Reaction';
  } else {
    verdictBanner.className = 'verdict-banner verdict-inconclusive';
    verdictTitle.textContent = 'Inconclusive Color Shift';
    verdictBadge.textContent = 'Inconclusive';
  }

  // 5. 3-Frame Photographic Strip
  document.getElementById('img-frame1').src = record.frame_1;
  document.getElementById('img-frame2').src = record.frame_2;
  document.getElementById('img-frame3').src = record.frame_3;

  // 6. Quantitative Telemetry Table
  const deltaEPre = record.delta_e_pre !== undefined ? Number(record.delta_e_pre).toFixed(4) : '0.0000';
  const deltaE = Number(record.delta_e).toFixed(4);
  const centroidDist =
    record.centroid_distance !== null &&
    record.centroid_distance !== undefined &&
    record.centroid_distance !== '' &&
    Number.isFinite(Number(record.centroid_distance))
      ? Number(record.centroid_distance).toFixed(4)
      : '\u2014';
  const calibrationText = record.calibration_applied ? 'Applied' : 'Not Needed';
  const gpsLat = Number(record.gps_lat).toFixed(6);
  const gpsLng = Number(record.gps_lng).toFixed(6);

  document.getElementById('table-delta-e-pre').textContent = deltaEPre;
  document.getElementById('table-delta-e').textContent = deltaE;
  document.getElementById('table-centroid-distance').textContent = centroidDist;
  document.getElementById('table-calibration').textContent = calibrationText;
  document.getElementById('table-gps').textContent = `${gpsLat}, ${gpsLng}`;

  // 7. Collapsible Hash & Chain Proof Drawer
  const chainStatusEl = document.getElementById('table-chain-status');
  chainStatusEl.textContent = chainValid ? 'CHAIN VALID' : 'CHAIN BROKEN';
  chainStatusEl.style.color = chainValid ? 'var(--success)' : 'var(--danger)';
  chainStatusEl.style.fontWeight = '700';

  document.getElementById('table-prev-hash').textContent = String(record.prev_hash || '');
  document.getElementById('table-timestamp').textContent =
    `${new Date(record.server_timestamp).toISOString()} (${new Date(record.server_timestamp).toUTCString()})`;
  document.getElementById('table-stored-hash').textContent = String(verificationResult.stored_hash || record.sha256_hash || '');
  document.getElementById('table-computed-hash').textContent = String(verificationResult.computed_hash || '');

  const statusEl = document.getElementById('table-integrity-status');
  if (isVerified) {
    statusEl.textContent = 'VERIFIED';
    statusEl.style.color = 'var(--success)';
  } else {
    statusEl.textContent = 'TAMPERED';
    statusEl.style.color = 'var(--danger)';
  }

  // 8. Deterministic Rule-Based Summary Paragraph (Zero AI Text)
  document.getElementById('narrative-report-text').textContent = generateNarrativeReport(record, verificationResult);
}

/**
 * Generates a strictly deterministic, rule-based summary paragraph explaining
 * both the AI kit verification status and the CIEDE2000 mathematical outcome.
 */
function generateNarrativeReport(record, verificationResult) {
  const timestampUTC = new Date(record.server_timestamp).toUTCString();
  const gpsLat = Number(record.gps_lat).toFixed(6);
  const gpsLng = Number(record.gps_lng).toFixed(6);
  const deltaEPre = record.delta_e_pre !== undefined ? Number(record.delta_e_pre).toFixed(4) : '0.0000';
  const deltaE = Number(record.delta_e).toFixed(4);
  const aiStatus = String(record.ai_verification_status || 'inconclusive').toLowerCase();
  const detectedObj = record.ai_detected_object ? String(record.ai_detected_object) : 'unspecified object';
  const resultStr = String(record.matched_result || '');
  const isVerified = verificationResult.status === 'VERIFIED';
  const uploadedBy = record.uploaded_by ? String(record.uploaded_by) : 'unknown';
  const chainStatusText = verificationResult.chain_valid !== false ? 'CHAIN VALID' : 'CHAIN BROKEN';
  const calNote = record.calibration_applied
    ? 'White-reference illumination calibration was applied to Frames 2 and 3 using the neutral Frame 1 baseline.'
    : 'Frame 1 did not trigger white-reference illumination calibration (calibration not needed).';

  let narrative = `On ${timestampUTC}, authenticated operator ${uploadedBy} recorded an automated forensic screening session under case identifier ${record.case_id} at GPS coordinates ${gpsLat}, ${gpsLng}. `;

  if (aiStatus === 'verified') {
    narrative += `STEP 0 KIT VERIFICATION: Automated pre-test visual screening confirmed an approved Modified Scott Reagent System kit (${detectedObj}). `;
  } else if (aiStatus === 'not_verified') {
    narrative += `STEP 0 KIT VERIFICATION: Pre-test visual screening flagged that the live camera frame did not depict an approved reagent kit (detected: ${detectedObj}); the pipeline proceeded in non-blocking demo mode and is not valid for evidentiary use. `;
  } else {
    narrative += `STEP 0 KIT VERIFICATION: Pre-test visual screening returned an inconclusive result; the pipeline proceeded in non-blocking demo mode and is not valid for evidentiary use. `;
  }

  narrative += `COLORIMETRY ANALYSIS: ${calNote} `;

  if (resultStr.includes('PRE-CONTAMINATED BASELINE')) {
    narrative += `Pre-reagent evaluation of Frame 1 revealed a baseline color within ΔE₀₀ ≤ 30.0000 of a calibrated reagent centroid, triggering the pre-contaminated baseline framing guard (${resultStr}). `;
  } else if (resultStr.includes('INSTANT SWAP')) {
    narrative += `Frame transition analysis detected an immediate pre-reagent jump (ΔE₀₀ 1→2 = ${deltaEPre} > 30.0000) without a subsequent 5-second reaction curve (ΔE₀₀ 2→3 = ${deltaE} < 10.0000), triggering the instant-swap framing guard (${resultStr}). `;
  } else if (resultStr.includes('NEGATIVE')) {
    narrative += `Following reagent addition, the 5.00-second incubation produced a perceptual shift of ΔE₀₀ = ${deltaE} (< 10.0000), resulting in ${resultStr}. `;
  } else if (resultStr.includes('AMBIGUOUS COLOR SHIFT')) {
    narrative += `Following reagent addition, the 5.00-second incubation produced ΔE₀₀ = ${deltaE}, but the two nearest calibrated reagent centroids fell within 10.0000 ΔE₀₀ units of each other, triggering the ambiguity guard (${resultStr}). `;
  } else if (resultStr.includes('PRESUMPTIVE POSITIVE')) {
    const cDist = record.centroid_distance !== null && record.centroid_distance !== undefined
      ? Number(record.centroid_distance).toFixed(4)
      : 'N/A';
    narrative += `Following reagent addition, the 5.00-second incubation produced ΔE₀₀ = ${deltaE} and converged to ${resultStr} (centroid distance ΔE₀₀ = ${cDist} ≤ 40.0000). `;
  } else {
    narrative += `Following reagent addition, the 5.00-second incubation produced ΔE₀₀ = ${deltaE}, which exceeded 40.0000 ΔE₀₀ from all calibrated reference centroids (${resultStr}). `;
  }

  if (isVerified) {
    narrative += `INTEGRITY SEAL: Server-side canonical SHA-256 and hash-chain verification (${chainStatusText}) succeeded byte-for-byte (${verificationResult.stored_hash}). Presumptive screening results require confirmatory GC-MS or LC-MS/MS laboratory testing.`;
  } else {
    narrative += `INTEGRITY ALERT: Cryptographic or hash-chain verification FAILED (${chainStatusText}; stored: ${verificationResult.stored_hash}, recomputed: ${verificationResult.computed_hash}), indicating post-commit alteration or broken chain continuity.`;
  }

  return narrative;
}

/**
 * NarcoTest Vision (NTV) — Client Application State Machine & Hardware Controller
 *
 * Architecture Compliance:
 * - View 1: Pre-Flight Hardware Permission Gate (Camera + Geolocation) + Operator Auth Gate
 * - View 2: Step 0 Live Kit Check (Gemini Vision) -> Step 1-3 Guided 3-Frame Capture
 * - View 3: Lock-Before-Display (Server-side jpeg-js + CIEDE2000 + prev_hash + SHA-256)
 * - View 4: Public Immutable Evidence Vault + Live Search + Chain/SHA-256 Tamper Verifier
 *
 * STRICT RULES:
 * - ZERO file inputs or gallery pickers (<input type="file"> strictly banned).
 * - ZERO mutating API calls (PUT, PATCH, DELETE) on evidence.
 * - Never render DB, user, or AI strings with innerHTML; strictly use .textContent.
 */

import {
  extractCenterROI,
  evaluateQualityGate
} from './colorMath.js';

const REACTION_DELAY_MS = 5000;
const CAPTURE_MAX_WIDTH = 480;
const ROI_SIZE = 100;

const state = {
  activeView: 'view-permissions',
  cameraGranted: false,
  gpsGranted: false,
  gpsCoords: null,
  mediaStream: null,
  isCapturing: false,
  verificationId: null,
  kitPhoto: null,
  aiVerificationResult: null,
  frame1: null,
  frame2: null,
  frame3: null,
  authenticated: false,
  authEmail: null,
  authFullName: null,
  pendingAction: null,
  vaultRecordsCache: []
};

const ID_MAP = {
  // Navigation
  navBtnTest: 'nav-btn-test',
  navBtnVault: 'nav-btn-vault',

  // Auth Header, Gate & Modal
  btnOpenLogin: 'btn-open-login',
  authUserPill: 'auth-user-pill',
  authUserEmail: 'auth-user-email',
  btnLogout: 'btn-logout',
  uploadAuthBanner: 'upload-auth-banner',
  uploadAuthTitle: 'upload-auth-title',
  uploadAuthDesc: 'upload-auth-desc',
  btnGateLogin: 'btn-gate-login',
  loginModal: 'login-modal',
  btnCloseLogin: 'btn-close-login',
  btnCancelLogin: 'btn-cancel-login',
  loginForm: 'login-form',
  loginEmail: 'login-email',
  loginPassword: 'login-password',
  btnTogglePassword: 'btn-toggle-password',
  loginErrorAlert: 'login-error-alert',
  btnLoginSubmit: 'btn-login-submit',

  // Views
  viewPermissions: 'view-permissions',
  viewCapture: 'view-capture',
  viewAnalysis: 'view-analysis',
  viewVault: 'view-vault',

  // View 1: Pre-Flight Gate
  badgeCameraStatus: 'badge-camera-status',
  badgeGpsStatus: 'badge-gps-status',
  labelGpsCoords: 'label-gps-coords',
  btnRequestPerms: 'btn-request-perms',
  btnStartTest: 'btn-start-test',
  permissionErrorAlert: 'permission-error-alert',

  // View 2: Live Kit Check & 3-Frame Capture
  cameraFeed: 'camera-feed',
  roiReticle: 'roi-reticle',
  captureCanvas: 'capture-canvas',
  timerDisplay: 'timer-display',
  captureStatusOverlay: 'capture-status-overlay',
  captureStatusText: 'capture-status-text',
  qualityGateError: 'quality-gate-error',
  qualityGateErrorText: 'quality-gate-error-text',
  btnRetryCapture: 'btn-retry-capture',

  stepKit: 'step-kit',
  stepBaseline: 'step-baseline',
  stepReaction: 'step-reaction',
  stepReacted: 'step-reacted',

  captureStepKitCheck: 'capture-step-kit-check',
  btnVerifyKit: 'btn-verify-kit',
  kitVerifyProgress: 'kit-verify-progress',
  kitVerifyProgressText: 'kit-verify-progress-text',
  kitVerifyResult: 'kit-verify-result',
  kitStatusBadge: 'kit-status-badge',
  kitConfidenceText: 'kit-confidence-text',
  kitDetectedObject: 'kit-detected-object',
  kitVerifyReason: 'kit-verify-reason',
  kitDemoActions: 'kit-demo-actions',
  btnRetryKit: 'btn-retry-kit',
  btnContinueDemo: 'btn-continue-demo',

  captureStepPrep: 'capture-step-prep',
  btnCaptureBaseline: 'btn-capture-baseline',
  captureStepReagent: 'capture-step-reagent',
  btnStartReaction: 'btn-start-reaction',

  // View 3: Lock-Before-Display
  lockingSpinner: 'locking-spinner',
  lockedReportContainer: 'locked-report-container',
  reportCaseId: 'report-case-id',
  reportTimestamp: 'report-timestamp',
  imgBaseline: 'img-baseline',
  imgReacted: 'img-reacted',
  reportDeltaE: 'report-delta-e',
  reportGps: 'report-gps',
  reportMatchedResult: 'report-matched-result',
  reportSha256: 'report-sha256',
  btnNextTest: 'btn-next-test',
  btnViewInVault: 'btn-view-in-vault',

  // View 4: Evidence Vault
  btnRefreshVault: 'btn-refresh-vault',
  vaultCountBadge: 'vault-count-badge',
  vaultSearchInput: 'vault-search-input',
  vaultRecordsBody: 'vault-records-body',
  tamperVerificationBanner: 'tamper-verification-banner',
  vaultCaseDetail: 'vault-case-detail',
  vaultDetailCaseId: 'vault-detail-case-id',
  btnCloseVaultDetail: 'btn-close-vault-detail',
  vaultDetailFrame1: 'vault-detail-frame1',
  vaultDetailFrame2: 'vault-detail-frame2',
  vaultDetailFrame3: 'vault-detail-frame3',
  vaultDetailOperator: 'vault-detail-operator',
  vaultDetailChainStatus: 'vault-detail-chain-status',
  vaultDetailAiStatus: 'vault-detail-ai-status',
  vaultDetailDeltaE: 'vault-detail-delta-e',
  vaultDetailGps: 'vault-detail-gps',
  vaultDetailResult: 'vault-detail-result'
};

const elements = new Proxy({}, {
  get(_target, prop) {
    if (typeof prop !== 'string') return undefined;
    const id = ID_MAP[prop] || prop;
    return (typeof document !== 'undefined') ? document.getElementById(id) : null;
  }
});

function addSafeListener(el, event, handler) {
  if (el && typeof el.addEventListener === 'function') {
    el.addEventListener(event, handler);
  }
}

/* =============================================================================
   Operator Authentication (HttpOnly Cookie Session)
   ============================================================================= */
function updateAuthUI() {
  const isLoggedIn = Boolean(state.authenticated && state.authEmail);

  if (elements.btnOpenLogin) {
    elements.btnOpenLogin.classList.toggle('hidden', isLoggedIn);
  }
  if (elements.authUserPill) {
    elements.authUserPill.classList.toggle('hidden', !isLoggedIn);
  }
  if (elements.authUserEmail) {
    elements.authUserEmail.textContent = isLoggedIn ? state.authEmail : '';
  }

  if (elements.uploadAuthBanner) {
    elements.uploadAuthBanner.classList.toggle('logged-in', isLoggedIn);
    elements.uploadAuthBanner.classList.toggle('logged-out', !isLoggedIn);
  }
  if (elements.uploadAuthTitle) {
    elements.uploadAuthTitle.textContent = isLoggedIn
      ? `Authenticated Operator: ${state.authEmail}${state.authFullName ? ` (${state.authFullName})` : ''}`
      : 'Operator Sign-In Required for New Tests';
  }
  if (elements.uploadAuthDesc) {
    elements.uploadAuthDesc.textContent = isLoggedIn
      ? 'You are authorized to run Step 0 AI kit verification, capture 3-frame evidence, and commit to the hash chain.'
      : 'Public Evidence Vault browsing and integrity verification are open to everyone. Sign in with a provisioned IIITL operator account before starting Step 0.';
  }
  if (elements.btnGateLogin) {
    elements.btnGateLogin.classList.toggle('hidden', isLoggedIn);
  }
}

function setAuthSession(email, fullName) {
  state.authenticated = Boolean(email);
  state.authEmail = email || null;
  state.authFullName = fullName || null;
  updateAuthUI();
}

function clearAuthSession() {
  state.authenticated = false;
  state.authEmail = null;
  state.authFullName = null;
  updateAuthUI();
}

async function restoreAuthSession() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) {
      clearAuthSession();
      return;
    }
    const data = await res.json();
    if (data && data.authenticated && data.email) {
      setAuthSession(data.email, data.full_name || null);
    } else {
      clearAuthSession();
    }
  } catch {
    clearAuthSession();
  }
}

function openLoginModal(pendingAction = null) {
  state.pendingAction = pendingAction;
  if (elements.loginErrorAlert) {
    elements.loginErrorAlert.classList.add('hidden');
    elements.loginErrorAlert.textContent = '';
  }
  if (elements.loginModal) {
    elements.loginModal.classList.remove('hidden');
  }
  if (elements.loginEmail) {
    elements.loginEmail.focus();
  }
}

function closeLoginModal() {
  state.pendingAction = null;
  if (elements.loginModal) {
    elements.loginModal.classList.add('hidden');
  }
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  if (elements.loginErrorAlert) {
    elements.loginErrorAlert.classList.add('hidden');
    elements.loginErrorAlert.textContent = '';
  }

  const email = elements.loginEmail ? elements.loginEmail.value.trim() : '';
  const password = elements.loginPassword ? elements.loginPassword.value : '';

  if (elements.btnLoginSubmit) elements.btnLoginSubmit.disabled = true;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Login failed (HTTP ${res.status})`);
    }

    setAuthSession(data.email, data.full_name || null);
    if (elements.loginPassword) elements.loginPassword.value = '';

    const nextAction = state.pendingAction;
    closeLoginModal();

    if (nextAction === 'start-test' && state.cameraGranted && state.gpsGranted) {
      openCameraAndAlign();
    }
  } catch (err) {
    if (elements.loginErrorAlert) {
      elements.loginErrorAlert.textContent = err.message;
      elements.loginErrorAlert.classList.remove('hidden');
    }
  } finally {
    if (elements.btnLoginSubmit) elements.btnLoginSubmit.disabled = false;
  }
}

async function handleLogout() {
  clearAuthSession();
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin'
    });
  } catch {
    // Ignore logout network failures
  }
  if (state.activeView === 'view-capture') {
    stopCamera();
    switchView('view-permissions');
  }
}

/* =============================================================================
   View Switching & State Navigation
   ============================================================================= */
function switchView(targetViewId) {
  const views = [
    elements.viewPermissions,
    elements.viewCapture,
    elements.viewAnalysis,
    elements.viewVault
  ];

  views.forEach((v) => {
    if (!v) return;
    if (v.id === targetViewId) {
      v.classList.remove('hidden');
      v.classList.add('active');
    } else {
      v.classList.add('hidden');
      v.classList.remove('active');
    }
  });

  state.activeView = targetViewId;

  if (targetViewId === 'view-vault') {
    if (elements.navBtnVault) elements.navBtnVault.classList.add('active');
    if (elements.navBtnTest) elements.navBtnTest.classList.remove('active');
    loadVaultRecords();
  } else {
    if (elements.navBtnTest) elements.navBtnTest.classList.add('active');
    if (elements.navBtnVault) elements.navBtnVault.classList.remove('active');
  }
}

/* =============================================================================
   View 1: Pre-Flight Hardware Permission Gate (Fail-Fast Pre-condition)
   ============================================================================= */
async function requestHardwarePermissions() {
  if (elements.permissionErrorAlert) {
    elements.permissionErrorAlert.classList.add('hidden');
    elements.permissionErrorAlert.textContent = '';
  }

  let cameraOk = false;
  let gpsOk = false;
  const errors = [];

  try {
    let testStream;
    try {
      testStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 640 },
          height: { ideal: 480 }
        }
      });
    } catch {
      testStream = await navigator.mediaDevices.getUserMedia({ video: true });
    }

    testStream.getTracks().forEach((track) => track.stop());
    cameraOk = true;
    state.cameraGranted = true;
    if (elements.badgeCameraStatus) {
      elements.badgeCameraStatus.textContent = 'GRANTED';
      elements.badgeCameraStatus.className = 'badge badge-granted';
    }
  } catch (err) {
    cameraOk = false;
    state.cameraGranted = false;
    if (elements.badgeCameraStatus) {
      elements.badgeCameraStatus.textContent = 'DENIED';
      elements.badgeCameraStatus.className = 'badge badge-denied';
    }
    errors.push('Camera: ' + (err.message || 'Access denied by user or device'));
  }

  try {
    if (!navigator.geolocation) {
      throw new Error('Geolocation API not supported by browser environment');
    }

    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        resolve,
        reject,
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
    });

    gpsOk = true;
    state.gpsGranted = true;
    state.gpsCoords = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude
    };
    if (elements.badgeGpsStatus) {
      elements.badgeGpsStatus.textContent = 'ACQUIRED';
      elements.badgeGpsStatus.className = 'badge badge-granted';
    }
    if (elements.labelGpsCoords) {
      elements.labelGpsCoords.textContent = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
    }
  } catch (err) {
    gpsOk = false;
    state.gpsGranted = false;
    if (elements.badgeGpsStatus) {
      elements.badgeGpsStatus.textContent = 'DENIED';
      elements.badgeGpsStatus.className = 'badge badge-denied';
    }
    if (elements.labelGpsCoords) {
      elements.labelGpsCoords.textContent = 'GPS fix unavailable';
    }
    errors.push('GPS: ' + (err.message || 'Position unavailable or denied'));
  }

  if (cameraOk && gpsOk) {
    if (elements.btnStartTest) {
      elements.btnStartTest.disabled = false;
      elements.btnStartTest.focus();
    }
  } else {
    if (elements.btnStartTest) {
      elements.btnStartTest.disabled = true;
    }
    if (elements.permissionErrorAlert) {
      elements.permissionErrorAlert.textContent = `Authorization incomplete: ${errors.join(' | ')}`;
      elements.permissionErrorAlert.classList.remove('hidden');
    }
  }
}

/* =============================================================================
   View 2: Step 0 Live Kit Check (AI) & Guided 3-Frame Capture
   ============================================================================= */

function resetKitCheckUI() {
  if (elements.captureStepKitCheck) elements.captureStepKitCheck.classList.remove('hidden');
  if (elements.btnVerifyKit) {
    elements.btnVerifyKit.classList.remove('hidden');
    elements.btnVerifyKit.disabled = false;
  }
  if (elements.kitVerifyProgress) elements.kitVerifyProgress.classList.add('hidden');
  if (elements.kitVerifyResult) {
    elements.kitVerifyResult.classList.add('hidden');
    elements.kitVerifyResult.classList.remove('status-verified', 'status-not-verified', 'status-inconclusive');
  }
  if (elements.kitDemoActions) elements.kitDemoActions.classList.add('hidden');
  if (elements.roiReticle) elements.roiReticle.classList.add('hidden');
}

async function openCameraAndAlign() {
  if (!state.authenticated) {
    openLoginModal('start-test');
    return;
  }

  if (!state.cameraGranted || !state.gpsGranted) {
    switchView('view-permissions');
    return;
  }

  switchView('view-capture');
  if (elements.qualityGateError) elements.qualityGateError.classList.add('hidden');
  resetCaptureIndicators();
  resetKitCheckUI();

  state.isCapturing = true;
  state.verificationId = null;
  state.kitPhoto = null;
  state.aiVerificationResult = null;
  state.frame1 = null;
  state.frame2 = null;
  state.frame3 = null;

  if (elements.captureStepPrep) elements.captureStepPrep.classList.add('hidden');
  if (elements.captureStepReagent) elements.captureStepReagent.classList.add('hidden');
  if (elements.btnCaptureBaseline) elements.btnCaptureBaseline.disabled = false;
  if (elements.btnStartReaction) elements.btnStartReaction.disabled = false;

  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 640 },
          height: { ideal: 480 }
        }
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ video: true });
    }

    state.mediaStream = stream;
    if (elements.cameraFeed) {
      elements.cameraFeed.srcObject = stream;
      await elements.cameraFeed.play();
    }

    setCaptureStatus('Step 0 — Frame the reagent test kit clearly for AI check.', false);
  } catch (err) {
    stopCamera();
    abortCapture('Camera initialization failed: ' + (err.message || 'Stream error'));
  }
}

function captureLiveJpeg(quality = 0.85) {
  const canvas = elements.captureCanvas;
  const video = elements.cameraFeed;
  if (!canvas || !video) return null;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const videoW = video.videoWidth || 640;
  const videoH = video.videoHeight || 480;

  const targetW = Math.min(CAPTURE_MAX_WIDTH, videoW);
  const targetH = Math.round((videoH / videoW) * targetW);

  canvas.width = targetW;
  canvas.height = targetH;
  ctx.drawImage(video, 0, 0, targetW, targetH);

  return canvas.toDataURL('image/jpeg', quality);
}

async function onVerifyKit() {
  if (!state.authenticated) {
    openLoginModal('start-test');
    return;
  }

  if (elements.btnVerifyKit) elements.btnVerifyKit.disabled = true;
  if (elements.kitVerifyResult) {
    elements.kitVerifyResult.classList.add('hidden');
    elements.kitVerifyResult.classList.remove('status-verified', 'status-not-verified', 'status-inconclusive');
  }
  if (elements.kitDemoActions) elements.kitDemoActions.classList.add('hidden');
  if (elements.kitVerifyProgress) elements.kitVerifyProgress.classList.remove('hidden');
  if (elements.kitVerifyProgressText) elements.kitVerifyProgressText.textContent = 'Analyzing live kit frame...';

  const kitPhoto = captureLiveJpeg(0.85);
  if (!kitPhoto) {
    if (elements.kitVerifyProgress) elements.kitVerifyProgress.classList.add('hidden');
    if (elements.btnVerifyKit) elements.btnVerifyKit.disabled = false;
    abortCapture('Unable to capture live kit frame from camera stream.');
    return;
  }

  state.kitPhoto = kitPhoto;

  const stageTimer = setTimeout(() => {
    if (elements.kitVerifyProgressText) {
      elements.kitVerifyProgressText.textContent = 'Comparing against approved reference...';
    }
  }, 600);

  let result;
  try {
    const res = await fetch('/api/verify-kit', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kit_photo: kitPhoto })
    });

    if (res.status === 401) {
      clearAuthSession();
      clearTimeout(stageTimer);
      if (elements.kitVerifyProgress) elements.kitVerifyProgress.classList.add('hidden');
      if (elements.btnVerifyKit) elements.btnVerifyKit.disabled = false;
      openLoginModal('start-test');
      return;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    result = data;
  } catch (err) {
    result = {
      verification_id: null,
      ai_verification_status: 'inconclusive',
      ai_detected_object: 'Network or server error',
      ai_reason: err.message || 'Could not reach kit verification endpoint.',
      ai_confidence: null
    };
  } finally {
    clearTimeout(stageTimer);
    if (elements.kitVerifyProgress) elements.kitVerifyProgress.classList.add('hidden');
  }

  state.verificationId = result.verification_id || null;
  state.aiVerificationResult = result;

  const status = String(result.ai_verification_status || 'inconclusive').toLowerCase();
  if (elements.kitVerifyResult) {
    elements.kitVerifyResult.classList.remove('hidden', 'status-verified', 'status-not-verified', 'status-inconclusive');
    if (status === 'verified') {
      elements.kitVerifyResult.classList.add('status-verified');
    } else if (status === 'not_verified') {
      elements.kitVerifyResult.classList.add('status-not-verified');
    } else {
      elements.kitVerifyResult.classList.add('status-inconclusive');
    }
  }

  if (elements.kitStatusBadge) {
    if (status === 'verified') {
      elements.kitStatusBadge.textContent = 'VERIFIED';
      elements.kitStatusBadge.className = 'badge badge-granted';
    } else if (status === 'not_verified') {
      elements.kitStatusBadge.textContent = 'NOT VERIFIED';
      elements.kitStatusBadge.className = 'badge badge-denied';
    } else {
      elements.kitStatusBadge.textContent = 'INCONCLUSIVE';
      elements.kitStatusBadge.className = 'badge badge-pending';
    }
  }

  if (elements.kitConfidenceText) {
    elements.kitConfidenceText.textContent =
      result.ai_confidence !== null && result.ai_confidence !== undefined
        ? `Confidence: ${(Number(result.ai_confidence) * 100).toFixed(0)}%`
        : '';
  }

  if (elements.kitDetectedObject) {
    elements.kitDetectedObject.textContent = result.ai_detected_object || 'Unspecified object';
  }
  if (elements.kitVerifyReason) {
    elements.kitVerifyReason.textContent = result.ai_reason || '';
  }

  if (status === 'verified') {
    if (elements.btnVerifyKit) elements.btnVerifyKit.classList.add('hidden');
    if (elements.kitDemoActions) elements.kitDemoActions.classList.add('hidden');
    setTimeout(() => {
      if (state.isCapturing) {
        enterThreeFrameAlignment();
      }
    }, 900);
  } else {
    if (elements.btnVerifyKit) elements.btnVerifyKit.classList.add('hidden');
    if (elements.kitDemoActions) elements.kitDemoActions.classList.remove('hidden');
  }
}

function onRetryKitPhoto() {
  state.verificationId = null;
  state.kitPhoto = null;
  state.aiVerificationResult = null;
  resetKitCheckUI();
}

function enterThreeFrameAlignment() {
  if (elements.stepKit) {
    elements.stepKit.classList.remove('active');
    elements.stepKit.classList.add('done');
  }
  if (elements.stepBaseline) {
    elements.stepBaseline.classList.add('active');
  }
  if (elements.captureStepKitCheck) elements.captureStepKitCheck.classList.add('hidden');
  if (elements.captureStepPrep) elements.captureStepPrep.classList.remove('hidden');
  if (elements.roiReticle) elements.roiReticle.classList.remove('hidden');
  setCaptureStatus('Alignment Mode — Place dry sample inside reticle.', false);
}

async function onCaptureBaseline() {
  if (elements.btnCaptureBaseline) elements.btnCaptureBaseline.disabled = true;
  setCaptureStatus('Sampling Baseline Frame (Frame 1)...', true);

  const frame1 = captureFrameAndCenterROI();
  if (!frame1) {
    if (elements.btnCaptureBaseline) elements.btnCaptureBaseline.disabled = false;
    abortCapture('Failed to capture baseline image');
    return;
  }

  const qg1 = evaluateQualityGate(frame1.roiImageData);

  if (!qg1.valid) {
    if (elements.btnCaptureBaseline) elements.btnCaptureBaseline.disabled = false;
    abortCapture(`Baseline Sample: ${qg1.reason}`);
    return;
  }

  state.frame1 = frame1;
  if (elements.stepBaseline) {
    elements.stepBaseline.classList.remove('active');
    elements.stepBaseline.classList.add('done');
  }
  if (elements.captureStepPrep) elements.captureStepPrep.classList.add('hidden');
  if (elements.captureStepReagent) elements.captureStepReagent.classList.remove('hidden');
  setCaptureStatus('Baseline locked. Add reagent to sample.', false);
}

async function onStartReaction() {
  if (elements.btnStartReaction) elements.btnStartReaction.disabled = true;
  if (elements.captureStepReagent) elements.captureStepReagent.classList.add('hidden');

  setCaptureStatus('Sampling Reaction Baseline (Frame 2, t=0s)...', true);
  if (elements.stepReaction) elements.stepReaction.classList.add('active');
  const frame2 = captureFrameAndCenterROI();
  state.frame2 = frame2;

  setCaptureStatus('Reaction incubation active (5.00s)...', true);
  await runCountdown(REACTION_DELAY_MS);

  setCaptureStatus('Sampling Reacted Frame (Frame 3, t=5s)...', true);
  const frame3 = captureFrameAndCenterROI();
  state.frame3 = frame3;

  if (elements.stepReaction) {
    elements.stepReaction.classList.remove('active');
    elements.stepReaction.classList.add('done');
  }
  if (elements.stepReacted) {
    elements.stepReacted.classList.add('done');
  }

  stopCamera();
  setCaptureStatus('', false);
  state.isCapturing = false;

  await processAndLockEvidence(state.frame1, frame2, frame3);
}

function captureFrameAndCenterROI() {
  const canvas = elements.captureCanvas;
  const video = elements.cameraFeed;
  if (!canvas || !video) return null;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const videoW = video.videoWidth || 640;
  const videoH = video.videoHeight || 480;

  const targetW = Math.min(CAPTURE_MAX_WIDTH, videoW);
  const targetH = Math.round((videoH / videoW) * targetW);

  canvas.width = targetW;
  canvas.height = targetH;

  ctx.drawImage(video, 0, 0, targetW, targetH);
  const base64Jpeg = canvas.toDataURL('image/jpeg', 0.8);
  const roiImageData = extractCenterROI(ctx, targetW, targetH, ROI_SIZE);

  return { base64Jpeg, roiImageData };
}

function runCountdown(durationMs) {
  return new Promise((resolve) => {
    const startTime = performance.now();
    const interval = setInterval(() => {
      const elapsed = performance.now() - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      if (elements.timerDisplay) {
        elements.timerDisplay.textContent = (remaining / 1000).toFixed(2) + 's';
      }

      if (remaining <= 0) {
        clearInterval(interval);
        if (elements.timerDisplay) {
          elements.timerDisplay.textContent = '0.00s';
        }
        resolve();
      }
    }, 40);
  });
}

function setCaptureStatus(text, visible) {
  if (elements.captureStatusText) {
    elements.captureStatusText.textContent = text;
  }
  if (elements.captureStatusOverlay) {
    if (visible) {
      elements.captureStatusOverlay.classList.remove('hidden');
    } else {
      elements.captureStatusOverlay.classList.add('hidden');
    }
  }
}

function resetCaptureIndicators() {
  if (elements.stepKit) elements.stepKit.className = 'step-indicator active';
  if (elements.stepBaseline) elements.stepBaseline.className = 'step-indicator';
  if (elements.stepReaction) elements.stepReaction.className = 'step-indicator';
  if (elements.stepReacted) elements.stepReacted.className = 'step-indicator';
  if (elements.timerDisplay) {
    elements.timerDisplay.textContent = (REACTION_DELAY_MS / 1000).toFixed(2) + 's';
  }
}

function stopCamera() {
  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }
  if (elements.cameraFeed) {
    elements.cameraFeed.srcObject = null;
  }
  state.isCapturing = false;
}

function abortCapture(reason) {
  stopCamera();
  if (elements.qualityGateErrorText) {
    elements.qualityGateErrorText.textContent = `INVALID CAPTURE: ${reason} — RETRY TEST`;
  }
  if (elements.qualityGateError) {
    elements.qualityGateError.classList.remove('hidden');
  }
  setCaptureStatus('', false);
  if (elements.captureStepKitCheck) elements.captureStepKitCheck.classList.add('hidden');
  if (elements.captureStepPrep) elements.captureStepPrep.classList.add('hidden');
  if (elements.captureStepReagent) elements.captureStepReagent.classList.add('hidden');
}

/* =============================================================================
   View 3: Authoritative Server Lock-Before-Display Protocol
   ============================================================================= */
async function processAndLockEvidence(frame1, frame2, frame3) {
  if (!state.authenticated) {
    openLoginModal();
    switchView('view-permissions');
    return;
  }

  switchView('view-analysis');

  if (elements.lockingSpinner) elements.lockingSpinner.classList.remove('hidden');
  if (elements.lockedReportContainer) elements.lockedReportContainer.classList.add('hidden');

  try {
    const payload = {
      frame_1: frame1.base64Jpeg,
      frame_2: frame2.base64Jpeg,
      frame_3: frame3.base64Jpeg,
      gps_lat: parseFloat(state.gpsCoords.lat.toFixed(6)),
      gps_lng: parseFloat(state.gpsCoords.lng.toFixed(6)),
      verification_id: state.verificationId || null
    };

    const res = await fetch('/api/lock', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (res.status === 401) {
      clearAuthSession();
      throw new Error('Operator session expired or missing. Please sign in again.');
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const lockedRecord = await res.json();
    window.location.href = `/report.html?id=${encodeURIComponent(lockedRecord.case_id)}`;
  } catch (err) {
    if (elements.lockingSpinner) elements.lockingSpinner.classList.add('hidden');
    alert('Cryptographic Lock Failed: ' + err.message + '\nEvidence was NOT committed to the permanent vault.');
    switchView('view-permissions');
  }
}

/* =============================================================================
   View 4: Public Read-Only Evidence Vault, Live Search & Chain Tamper Verifier
   ============================================================================= */
function getAiPillInfo(status) {
  const normalized = String(status || 'inconclusive').toLowerCase();
  if (normalized === 'verified') {
    return { label: 'AI: VERIFIED', cls: 'badge badge-success ai-pill-compact' };
  }
  if (normalized === 'not_verified') {
    return { label: 'AI: NOT VERIFIED', cls: 'badge badge-danger ai-pill-compact' };
  }
  return { label: 'AI: INCONCLUSIVE', cls: 'badge badge-pending ai-pill-compact' };
}

function buildVaultCard(rec) {
  const card = document.createElement('div');
  card.className = 'evidence-vault-card';

  const header = document.createElement('div');
  header.className = 'vault-card-header';

  const idGroup = document.createElement('div');
  idGroup.className = 'case-id-group';
  const idLabel = document.createElement('span');
  idLabel.className = 'card-field-label';
  idLabel.textContent = 'Case Identifier';
  const idValue = document.createElement('span');
  idValue.className = 'case-id-mono';
  idValue.textContent = String(rec.case_id || '');
  idGroup.appendChild(idLabel);
  idGroup.appendChild(idValue);

  const badgesStack = document.createElement('div');
  badgesStack.className = 'vault-badges-stack';

  const resultBadge = document.createElement('span');
  let badgeClass = 'badge-pending';
  const resText = String(rec.matched_result || '');
  if (resText.includes('POSITIVE')) {
    badgeClass = 'badge-success';
  } else if (resText.includes('NEGATIVE')) {
    badgeClass = 'badge-pending';
  } else if (resText.includes('INCONCLUSIVE') || resText.includes('FRAMING')) {
    badgeClass = 'badge-danger';
  }
  resultBadge.className = `badge ${badgeClass}`;
  resultBadge.textContent = resText;

  const aiInfo = getAiPillInfo(rec.ai_verification_status);
  const aiPill = document.createElement('span');
  aiPill.className = aiInfo.cls;
  aiPill.textContent = aiInfo.label;

  badgesStack.appendChild(resultBadge);
  badgesStack.appendChild(aiPill);

  header.appendChild(idGroup);
  header.appendChild(badgesStack);
  card.appendChild(header);

  const telemetry = document.createElement('div');
  telemetry.className = 'vault-card-telemetry';

  const makeCell = (labelText, valueText, extraClass = '') => {
    const cell = document.createElement('div');
    cell.className = `telemetry-cell ${extraClass}`.trim();
    const lbl = document.createElement('span');
    lbl.className = 'card-field-label';
    lbl.textContent = labelText;
    const val = document.createElement('span');
    val.className = extraClass.includes('highlight-val') ? 'telemetry-value highlight' : 'telemetry-value';
    val.textContent = valueText;
    cell.appendChild(lbl);
    cell.appendChild(val);
    return cell;
  };

  telemetry.appendChild(makeCell('Timestamp (UTC)', new Date(rec.server_timestamp).toUTCString()));
  telemetry.appendChild(makeCell('Uploaded By', String(rec.uploaded_by || 'unknown')));
  telemetry.appendChild(
    makeCell(
      'Pre-Shift (\u0394E\u2080\u2080 1\u21922)',
      rec.delta_e_pre !== undefined ? Number(rec.delta_e_pre).toFixed(4) : '0.0000',
      'highlight-val'
    )
  );
  telemetry.appendChild(
    makeCell('Reaction Shift (\u0394E\u2080\u2080 2\u21923)', Number(rec.delta_e).toFixed(4), 'highlight-val')
  );
  telemetry.appendChild(
    makeCell(
      'GPS Coordinate Fix',
      `${Number(rec.gps_lat).toFixed(6)}, ${Number(rec.gps_lng).toFixed(6)}`,
      'full-width'
    )
  );

  card.appendChild(telemetry);

  const actions = document.createElement('div');
  actions.className = 'vault-card-actions';

  const verifyBtn = document.createElement('button');
  verifyBtn.className = 'btn btn-secondary btn-sm btn-verify';
  verifyBtn.type = 'button';
  verifyBtn.textContent = 'Verify Integrity';
  verifyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    verifyRecordIntegrity(rec.case_id);
  });

  const reportLink = document.createElement('a');
  reportLink.href = `/report.html?id=${encodeURIComponent(rec.case_id)}`;
  reportLink.target = '_blank';
  reportLink.rel = 'noopener noreferrer';
  reportLink.className = 'btn btn-primary btn-sm btn-view-report';
  reportLink.textContent = 'View Official Report \u2197';

  actions.appendChild(verifyBtn);
  actions.appendChild(reportLink);
  card.appendChild(actions);

  return card;
}

function renderVaultRecords(records) {
  if (!elements.vaultRecordsBody) return;

  if (elements.vaultCountBadge) {
    elements.vaultCountBadge.textContent = `${records.length} record${records.length === 1 ? '' : 's'}`;
  }

  elements.vaultRecordsBody.textContent = '';

  if (!records || records.length === 0) {
    const hasFilter = elements.vaultSearchInput && elements.vaultSearchInput.value.trim().length > 0;
    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'vault-empty-state';
    emptyMsg.textContent = hasFilter
      ? 'No evidence records match your search filter.'
      : 'No evidence records committed to the vault yet.';
    elements.vaultRecordsBody.appendChild(emptyMsg);
    return;
  }

  records.forEach((rec) => {
    elements.vaultRecordsBody.appendChild(buildVaultCard(rec));
  });
}

function filterVaultRecords() {
  const query = elements.vaultSearchInput ? elements.vaultSearchInput.value.trim().toLowerCase() : '';
  if (!query) {
    renderVaultRecords(state.vaultRecordsCache);
    return;
  }

  const filtered = state.vaultRecordsCache.filter((rec) => {
    return (
      String(rec.case_id || '').toLowerCase().includes(query) ||
      String(rec.matched_result || '').toLowerCase().includes(query) ||
      String(rec.uploaded_by || '').toLowerCase().includes(query) ||
      String(rec.ai_verification_status || '').toLowerCase().includes(query)
    );
  });
  renderVaultRecords(filtered);
}

async function loadVaultRecords() {
  if (elements.vaultRecordsBody) {
    elements.vaultRecordsBody.textContent = '';
    const loadingMsg = document.createElement('div');
    loadingMsg.className = 'vault-empty-state';
    loadingMsg.textContent = 'Fetching locked evidence records...';
    elements.vaultRecordsBody.appendChild(loadingMsg);
  }
  if (elements.tamperVerificationBanner) {
    elements.tamperVerificationBanner.classList.add('hidden');
  }
  if (elements.vaultCaseDetail) {
    elements.vaultCaseDetail.classList.add('hidden');
  }

  try {
    const res = await fetch('/api/evidence');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const records = await res.json();
    state.vaultRecordsCache = Array.isArray(records) ? records : [];
    filterVaultRecords();
  } catch (err) {
    if (elements.vaultRecordsBody) {
      elements.vaultRecordsBody.textContent = '';
      const errDiv = document.createElement('div');
      errDiv.className = 'alert alert-danger';
      errDiv.textContent = `Failed to load vault records: ${err.message}`;
      elements.vaultRecordsBody.appendChild(errDiv);
    }
  }
}

function renderTamperBanner(caseId, result) {
  const banner = elements.tamperVerificationBanner;
  if (!banner) return;

  banner.textContent = '';
  banner.classList.remove('hidden', 'verified', 'tampered');

  const titleEl = document.createElement('strong');
  const descEl = document.createElement('span');
  descEl.style.fontSize = '0.75rem';
  descEl.style.display = 'block';
  descEl.style.marginTop = '0.25rem';
  descEl.style.marginBottom = '0.5rem';

  const chainValid = result.chain_valid !== false;
  const chainLabel = chainValid ? 'CHAIN VALID' : 'CHAIN BROKEN';
  const prevHashValue = result.record && result.record.prev_hash ? String(result.record.prev_hash) : '';

  const makeHashBox = (labelText, hashVal, colorVar) => {
    const box = document.createElement('div');
    box.className = 'hash-box';
    const lbl = document.createElement('span');
    lbl.className = 'hash-box-label';
    lbl.textContent = labelText;
    const code = document.createElement('code');
    code.style.color = colorVar;
    code.style.fontWeight = '700';
    code.textContent = String(hashVal || '');
    box.appendChild(lbl);
    box.appendChild(code);
    return box;
  };

  if (result.status === 'VERIFIED') {
    banner.classList.add('verified');
    titleEl.textContent = `\u2714 INTEGRITY VERIFIED (${chainLabel}) \u2022 CASE: ${caseId}`;
    descEl.style.color = '#047857';
    descEl.textContent = 'Server recomputed SHA-256 and previous-record hash chain match byte-for-byte:';

    const grid = document.createElement('div');
    grid.className = 'hash-comparison-grid';
    grid.appendChild(makeHashBox('Verified SHA-256 Digest', result.stored_hash, 'var(--status-granted)'));
    grid.appendChild(makeHashBox(`Previous Record Hash (prev_hash) \u2022 ${chainLabel}`, prevHashValue, 'var(--status-granted)'));

    banner.appendChild(titleEl);
    banner.appendChild(descEl);
    banner.appendChild(grid);
  } else {
    banner.classList.add('tampered');
    titleEl.textContent = `\u26A0 TAMPERING DETECTED (${chainLabel}) \u2022 CASE: ${caseId}`;
    descEl.style.color = '#B91C1C';
    descEl.textContent = !chainValid
      ? 'Hash-chain continuity broken or cryptographic signature divergence detected:'
      : 'Cryptographic signature divergence! Database row has been altered post-commitment:';

    const grid = document.createElement('div');
    grid.className = 'hash-comparison-grid';
    grid.appendChild(makeHashBox('Stored Hash in Vault', result.stored_hash, 'var(--status-pending)'));
    grid.appendChild(makeHashBox('Recomputed Canonical Hash', result.computed_hash, 'var(--status-denied)'));
    grid.appendChild(makeHashBox(`Stored prev_hash (${chainLabel})`, prevHashValue, chainValid ? 'var(--text-main)' : 'var(--status-denied)'));
    grid.appendChild(makeHashBox('Expected prev_hash', result.expected_prev_hash || '', 'var(--status-granted)'));

    banner.appendChild(titleEl);
    banner.appendChild(descEl);
    banner.appendChild(grid);
  }

  banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function verifyRecordIntegrity(caseId) {
  try {
    if (elements.tamperVerificationBanner) {
      elements.tamperVerificationBanner.classList.add('hidden');
    }
    const res = await fetch(`/api/evidence/${encodeURIComponent(caseId)}/verify`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json();

    renderTamperBanner(caseId, result);

    if (result.record) {
      if (elements.vaultDetailCaseId) elements.vaultDetailCaseId.textContent = result.record.case_id;
      if (elements.vaultDetailFrame1) elements.vaultDetailFrame1.src = result.record.frame_1;
      if (elements.vaultDetailFrame2) elements.vaultDetailFrame2.src = result.record.frame_2;
      if (elements.vaultDetailFrame3) elements.vaultDetailFrame3.src = result.record.frame_3 || result.record.frame_2;
      if (elements.vaultDetailOperator) elements.vaultDetailOperator.textContent = result.record.uploaded_by || 'unknown';
      if (elements.vaultDetailChainStatus) {
        elements.vaultDetailChainStatus.textContent = result.chain_valid ? 'CHAIN VALID' : 'CHAIN BROKEN';
      }
      if (elements.vaultDetailAiStatus) {
        elements.vaultDetailAiStatus.textContent = String(result.record.ai_verification_status || 'inconclusive').toUpperCase();
      }
      if (elements.vaultDetailDeltaE) elements.vaultDetailDeltaE.textContent = Number(result.record.delta_e).toFixed(4);
      if (elements.vaultDetailGps) elements.vaultDetailGps.textContent = `${Number(result.record.gps_lat).toFixed(6)}, ${Number(result.record.gps_lng).toFixed(6)}`;
      if (elements.vaultDetailResult) elements.vaultDetailResult.textContent = result.record.matched_result;
      if (elements.vaultCaseDetail) elements.vaultCaseDetail.classList.remove('hidden');
    }
  } catch (err) {
    alert('Integrity verification request failed: ' + err.message);
  }
}

/* =============================================================================
   Utilities & Event Wiring
   ============================================================================= */
let isInitialized = false;
function initEventListeners() {
  if (isInitialized) return;
  isInitialized = true;

  addSafeListener(elements.navBtnTest, 'click', () => switchView('view-permissions'));
  addSafeListener(elements.navBtnVault, 'click', () => switchView('view-vault'));

  addSafeListener(elements.btnOpenLogin, 'click', () => openLoginModal());
  addSafeListener(elements.btnGateLogin, 'click', () => openLoginModal());
  addSafeListener(elements.btnCloseLogin, 'click', closeLoginModal);
  addSafeListener(elements.btnCancelLogin, 'click', closeLoginModal);
  addSafeListener(elements.btnLogout, 'click', handleLogout);
  addSafeListener(elements.loginForm, 'submit', handleLoginSubmit);
  addSafeListener(elements.btnTogglePassword, 'click', () => {
    if (!elements.loginPassword || !elements.btnTogglePassword) return;
    const isPassword = elements.loginPassword.type === 'password';
    elements.loginPassword.type = isPassword ? 'text' : 'password';
    elements.btnTogglePassword.textContent = isPassword ? 'Hide' : 'Show';
  });
  addSafeListener(elements.loginModal, 'click', (e) => {
    if (e.target === elements.loginModal) closeLoginModal();
  });

  addSafeListener(elements.btnRequestPerms, 'click', requestHardwarePermissions);
  addSafeListener(elements.btnStartTest, 'click', openCameraAndAlign);

  addSafeListener(elements.btnVerifyKit, 'click', onVerifyKit);
  addSafeListener(elements.btnRetryKit, 'click', onRetryKitPhoto);
  addSafeListener(elements.btnContinueDemo, 'click', enterThreeFrameAlignment);
  addSafeListener(elements.btnCaptureBaseline, 'click', onCaptureBaseline);
  addSafeListener(elements.btnStartReaction, 'click', onStartReaction);
  addSafeListener(elements.btnRetryCapture, 'click', () => {
    if (elements.qualityGateError) elements.qualityGateError.classList.add('hidden');
    openCameraAndAlign();
  });

  addSafeListener(elements.btnNextTest, 'click', () => switchView('view-permissions'));
  addSafeListener(elements.btnViewInVault, 'click', () => switchView('view-vault'));

  addSafeListener(elements.btnRefreshVault, 'click', loadVaultRecords);
  addSafeListener(elements.vaultSearchInput, 'input', filterVaultRecords);
  addSafeListener(elements.btnCloseVaultDetail, 'click', () => {
    if (elements.vaultCaseDetail) elements.vaultCaseDetail.classList.add('hidden');
  });

  if (elements.btnStartTest) {
    elements.btnStartTest.disabled = true;
  }

  updateAuthUI();
  restoreAuthSession();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEventListeners);
  } else {
    initEventListeners();
  }
}

export {
  state,
  switchView,
  requestHardwarePermissions,
  openCameraAndAlign,
  onVerifyKit,
  onCaptureBaseline,
  onStartReaction,
  processAndLockEvidence,
  loadVaultRecords,
  verifyRecordIntegrity
};

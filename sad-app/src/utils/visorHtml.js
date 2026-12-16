/**
 * MediaPipe Spatial Tactical Visor HTML runtime (21-pt HandLandmarker + FaceLandmarker + SpeechRecognition).
 * - Precision Pinch State Machine:
 *   * Cursor Freeze on Pinch (dist < 0.065) so bending index never drags off target
 *   * Pinch + Swipe Left/Right (dist < 0.055, |dx| > 0.09) -> TAB_NEXT / TAB_PREV
 *   * Clean Single Click (dist < 0.048 released < 450ms without swipe, 700ms cooldown)
 *   * Pinch & Hold (> 550ms without swipe) -> DRAG_START / CURSOR / DRAG_END
 *   * Thumb (4) + Pinky (20) Pinch (dist < 0.045, 800ms cooldown) -> RIGHT_CLICK
 *   * Open Palm 700ms -> MEDIA_TOGGLE | 3-Finger -> SCROLL | Fist -> Open Palm -> HAND_THROW
 * - Real PNG Snapshot capture (window.captureSadSnapshot)
 * - Continuous hands-free Web SpeechRecognition auto-restarting on end
 */
export const VISOR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #13161C;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      color: #E6E8EC;
    }
    .stage {
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #13161C;
    }
    video {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      transform: scaleX(-1);
      opacity: 0.9;
    }
    canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .status-pill {
      position: absolute;
      left: 10px;
      bottom: 10px;
      max-width: 58%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      padding: 4px 8px;
      border-radius: 6px;
      background: rgba(28, 32, 41, 0.88);
      border: 2px solid #323A48;
      font-size: 10px;
      font-weight: 700;
      color: #8E95A2;
      letter-spacing: 0.6px;
      pointer-events: none;
    }
    .status-pill.ok {
      color: #4DB6AC;
      border-color: #4DB6AC;
    }
  </style>
</head>
<body>
  <div class="stage">
    <video id="cam" autoplay playsinline muted></video>
    <canvas id="overlay"></canvas>
    <div id="status" class="status-pill">[+] INIT OPTICS...</div>
  </div>

  <script type="module">
    const video = document.getElementById('cam');
    const canvas = document.getElementById('overlay');
    const ctx = canvas.getContext('2d');
    const statusEl = document.getElementById('status');

    // Offscreen composite canvas for PNG snapshot capture
    const snapCanvas = document.createElement('canvas');
    snapCanvas.width = 240;
    snapCanvas.height = 180;
    const snapCtx = snapCanvas.getContext('2d');

    const HAND_CONNECTIONS = [
      [0,1],[1,2],[2,3],[3,4],
      [0,5],[5,6],[6,7],[7,8],
      [5,9],[9,10],[10,11],[11,12],
      [9,13],[13,14],[14,15],[15,16],
      [13,17],[17,18],[18,19],[19,20],[0,17]
    ];

    let state = {
      mode: 'GUARD',
      fps: 3,
      facing: 'front',
      authActive: false,
      authHighlightIndex: false,
      voiceEnabled: false,
      sensitivity: 0.65,
      lastProcessTs: 0,
      lastPostTs: 0,
      lastCursorPostTs: 0,
      lastNx: 0.5,
      lastNy: 0.5,
      // Precision Pinch-Freeze / Swipe-Tab / Click / Drag state
      pinchActive: false,
      pinchStartTs: 0,
      pinchStartX: 0.5,
      pinchedTight: false,
      tabSwipedThisPinch: false,
      isDragging: false,
      lastClickTs: 0,
      lastRightClickTs: 0,
      // 3-finger scroll state
      threeFingerLastY: null,
      lastScrollTs: 0,
      // Fist -> Open Palm throw + Open Palm 700ms media
      lastFistTs: 0,
      palmHoldStart: 0,
      lastMediaTs: 0,
      lastThrowTs: 0,
      gestureBadge: 'IDLE',
      validHandStreak: 0,
      prevCandidateWrist: null,
      hadHand: false,
      emaLandmarks: null,
      emaPalmX: 0.5,
      emaPalmY: 0.5,
      emaTipX: 0.5,
      emaTipY: 0.5,
      trailPoints: [],
      flash: { label: '', color: '#00E5FF', until: 0 },
    };

    let faceLandmarker = null;
    let handLandmarker = null;
    let recognition = null;
    let voiceStarted = false;
    let voiceRestartTimer = null;
    let lastVoiceTrigger = { cmd: '', ts: 0 };

    function postToRN(payload) {
      try {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      } catch (_e) {}
    }

    const descCanvas = document.createElement('canvas');
    descCanvas.width = 64;
    descCanvas.height = 48;
    const descCtx = descCanvas.getContext('2d', { willReadFrequently: true });

    function readMirroredCanvasPixels() {
      if (!video || video.readyState < 2) return null;
      const dw = 64, dh = 48;
      descCtx.save();
      descCtx.clearRect(0, 0, dw, dh);
      if (state.facing === 'front') {
        descCtx.translate(dw, 0);
        descCtx.scale(-1, 1);
      }
      descCtx.drawImage(video, 0, 0, dw, dh);
      descCtx.restore();
      return { dw, dh, data: descCtx.getImageData(0, 0, dw, dh).data };
    }

    function detectSkinFaceRoi(pxPack) {
      if (!pxPack) return null;
      const { dw, dh, data } = pxPack;
      let sumX = 0, sumY = 0, skinCnt = 0;
      let minSx = dw, maxSx = 0, minSy = dh, maxSy = 0;
      let lumSum = 0, lumSq = 0, tot = 0;
      for (let y = 4; y < dh - 4; y++) {
        for (let x = 6; x < dw - 6; x++) {
          const idx = (y * dw + x) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          lumSum += lum;
          lumSq += lum * lum;
          tot++;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          if (r > 58 && g > 32 && b > 16 && r > g && r > b && (maxC - minC) > 10) {
            sumX += x;
            sumY += y;
            skinCnt++;
            if (x < minSx) minSx = x;
            if (x > maxSx) maxSx = x;
            if (y < minSy) minSy = y;
            if (y > maxSy) maxSy = y;
          }
        }
      }
      const gMean = lumSum / Math.max(1, tot);
      const lumStd = Math.sqrt(Math.max(0, lumSq / Math.max(1, tot) - gMean * gMean));
      const skinRatio = skinCnt / Math.max(1, tot);
      if (skinCnt < 55 || lumStd < 0.025 || skinRatio < 0.055) return null;

      const cx = Math.max(0.24, Math.min(0.76, (sumX / skinCnt) / dw));
      const cy = Math.max(0.24, Math.min(0.74, (sumY / skinCnt) / dh));
      const w = Math.max(0.28, Math.min(0.58, ((maxSx - minSx + 1) / dw) * 0.92));
      const h = Math.max(0.38, Math.min(0.74, ((maxSy - minSy + 1) / dh) * 0.92));

      // Compute horizontal skin-weighted asymmetry for live yaw angle estimation
      let leftSkin = 0, rightSkin = 0;
      const midPx = cx * dw;
      for (let y = Math.floor(cy * dh - h * dh * 0.4); y <= Math.ceil(cy * dh + h * dh * 0.4); y++) {
        if (y < 0 || y >= dh) continue;
        for (let x = Math.floor(cx * dw - w * dw * 0.5); x <= Math.ceil(cx * dw + w * dw * 0.5); x++) {
          if (x < 0 || x >= dw) continue;
          const idx = (y * dw + x) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          if (r > 58 && g > 32 && b > 16 && r > g && r > b && (Math.max(r, g, b) - Math.min(r, g, b)) > 10) {
            if (x < midPx) leftSkin += 1;
            else rightSkin += 1;
          }
        }
      }
      const skinAsym = (rightSkin - leftSkin) / Math.max(10, rightSkin + leftSkin);
      const yawAngle = Math.max(-0.55, Math.min(0.55, skinAsym * 1.15));

      return {
        x1: Number(Math.max(0.08, cx - w / 2).toFixed(3)),
        y1: Number(Math.max(0.08, cy - h / 2).toFixed(3)),
        x2: Number(Math.min(0.92, cx + w / 2).toFixed(3)),
        y2: Number(Math.min(0.92, cy + h / 2).toFixed(3)),
        cx: Number(cx.toFixed(3)),
        cy: Number(cy.toFixed(3)),
        w: Number(w.toFixed(3)),
        h: Number(h.toFixed(3)),
        yawAngle: Number(yawAngle.toFixed(4)),
      };
    }

    function computePixelDescriptor(roiBox, mpYaw, prePxPack) {
      try {
        const pxPack = prePxPack || readMirroredCanvasPixels();
        if (!pxPack) return null;
        const { dw, dh, data } = pxPack;

        // Center-crop dynamically around detected (faceCx, faceCy) so head turns stay centered in the grid
        const detectedRoi = roiBox || detectSkinFaceRoi(pxPack);
        const yawVal = typeof mpYaw === 'number' && Math.abs(mpYaw) > 0.005
          ? mpYaw
          : (detectedRoi && typeof detectedRoi.yawAngle === 'number' ? detectedRoi.yawAngle : 0);

        let cx = 0.5, cy = 0.48, cw = 0.42, ch = 0.58;
        if (detectedRoi) {
          const rawW = Math.max(0.22, (detectedRoi.x2 - detectedRoi.x1) || detectedRoi.w || 0.42);
          const rawH = Math.max(0.28, (detectedRoi.y2 - detectedRoi.y1) || detectedRoi.h || 0.58);
          cx = typeof detectedRoi.cx === 'number' ? detectedRoi.cx : (detectedRoi.x1 + detectedRoi.x2) * 0.5;
          cy = typeof detectedRoi.cy === 'number' ? detectedRoi.cy : (detectedRoi.y1 + detectedRoi.y2) * 0.5;
          cw = Math.max(0.24, Math.min(0.62, rawW * 0.80));
          ch = Math.max(0.28, Math.min(0.72, rawH * 0.84));
        }

        // Shift crop window slightly opposite yaw parallax to lock onto central facial core
        const adjCx = Math.max(0.20, Math.min(0.80, cx - Math.sin(yawVal) * cw * 0.08));
        const rx0 = Math.max(0, Math.floor((adjCx - cw * 0.5) * dw));
        const ry0 = Math.max(0, Math.floor((cy - ch * 0.5) * dh));
        const rx1 = Math.min(dw - 1, Math.ceil((adjCx + cw * 0.5) * dw));
        const ry1 = Math.min(dh - 1, Math.ceil((cy + ch * 0.5) * dh));
        const rw = Math.max(8, rx1 - rx0 + 1);
        const rh = Math.max(8, ry1 - ry0 + 1);

        // Pass 1: ROI mean-brightness & contrast normalization stats
        let roiLumSum = 0;
        let roiLumSqSum = 0;
        let roiTotalPx = 0;
        for (let y = ry0; y <= ry1; y++) {
          for (let x = rx0; x <= rx1; x++) {
            const idx = (y * dw + x) * 4;
            const lum = (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]) / 255;
            roiLumSum += lum;
            roiLumSqSum += lum * lum;
            roiTotalPx += 1;
          }
        }
        const roiMean = roiLumSum / Math.max(1, roiTotalPx);
        const roiStd = Math.max(0.015, Math.sqrt(Math.max(0, roiLumSqSum / Math.max(1, roiTotalPx) - roiMean * roiMean)));

        const raw16 = new Array(16).fill(0);
        const cnt16 = new Array(16).fill(0);
        const rgbNormR9 = new Array(9).fill(0);
        const rgbNormG9 = new Array(9).fill(0);
        const cnt9 = new Array(9).fill(0);
        let skinPx = 0;
        let totalPx = 0;
        let leftLum = 0;
        let rightLum = 0;

        // Pass 2: Extract mean- & contrast-normalized luminance grid + illumination-invariant RGB ratios
        for (let y = ry0; y <= ry1; y++) {
          const gy = Math.min(3, Math.floor(((y - ry0) / rh) * 4));
          const gy3 = Math.min(2, Math.floor(((y - ry0) / rh) * 3));
          for (let x = rx0; x <= rx1; x++) {
            const gx = Math.min(3, Math.floor(((x - rx0) / rw) * 4));
            const gx3 = Math.min(2, Math.floor(((x - rx0) / rw) * 3));
            const idx = (y * dw + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const rawLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            const normLum = Math.max(-2.5, Math.min(2.5, (rawLum - roiMean) / roiStd));

            const cell = gy * 4 + gx;
            raw16[cell] += normLum;
            cnt16[cell] += 1;

            const c9 = gy3 * 3 + gx3;
            const sumRgb = Math.max(12, r + g + b);
            rgbNormR9[c9] += r / sumRgb;
            rgbNormG9[c9] += g / sumRgb;
            cnt9[c9] += 1;

            if (x - rx0 < rw / 2) leftLum += rawLum;
            else rightLum += rawLum;

            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            if (r > 58 && g > 32 && b > 16 && r > g && r > b && (maxC - minC) > 10) {
              skinPx += 1;
            }
            totalPx += 1;
          }
        }

        const mean16 = raw16.map((s, i) => s / Math.max(1, cnt16[i]));
        const rgbNorm9 = [];
        for (let k = 0; k < 9; k++) {
          rgbNorm9.push(Number((rgbNormR9[k] / Math.max(1, cnt9[k])).toFixed(4)));
          rgbNorm9.push(Number((rgbNormG9[k] / Math.max(1, cnt9[k])).toFixed(4)));
        }

        const lumStd = Math.sqrt(Math.max(0, roiLumSqSum / Math.max(1, roiTotalPx) - roiMean * roiMean));

        const zMean = mean16.reduce((a, b) => a + b, 0) / 16;
        const zStd = Math.sqrt(mean16.reduce((a, b) => a + (b - zMean) * (b - zMean), 0) / 16);
        const zones16 = mean16.map((v) => zStd > 1e-4 ? Number(((v - zMean) / zStd).toFixed(4)) : 0);

        const rowAvg = (rIdx) => (zones16[rIdx * 4] + zones16[rIdx * 4 + 1] + zones16[rIdx * 4 + 2] + zones16[rIdx * 4 + 3]) / 4;
        const eyeBrowBand = Number(rowAvg(0).toFixed(4));
        const eyeSocketContrast = Number((zones16[5] + zones16[6] - (zones16[4] + zones16[7]) * 0.5).toFixed(4));
        const noseCheekGradient = Number((rowAvg(2) - rowAvg(1)).toFixed(4));
        const jawContour = Number(rowAvg(3).toFixed(4));
        const skinChrominanceRatio = Number((skinPx / Math.max(1, totalPx)).toFixed(4));
        const lumYaw = (leftLum - rightLum) / Math.max(1, totalPx * 0.25);
        const yawAngle = Number(Math.max(-0.55, Math.min(0.55, typeof mpYaw === 'number' && Math.abs(mpYaw) > 0.005 ? (mpYaw * 0.78 + lumYaw * 0.22) : yawVal)).toFixed(4));

        return {
          zones16,
          rgbNorm9,
          eyeBrowBand,
          eyeSocketContrast,
          noseCheekGradient,
          jawContour,
          skinChrominanceRatio,
          lumStd: Number(lumStd.toFixed(4)),
          faceCx: Number(cx.toFixed(3)),
          faceCy: Number(cy.toFixed(3)),
          faceW: Number(cw.toFixed(3)),
          faceH: Number(ch.toFixed(3)),
          yawAngle,
          yawOffset: yawAngle,
          isWallOrEmpty: lumStd < 0.022 && skinChrominanceRatio < 0.04,
        };
      } catch (_e) {
        return null;
      }
    }

    window.captureSadSnapshot = function(reqId, includeOverlay) {
      try {
        const w = snapCanvas.width;
        const h = snapCanvas.height;
        snapCtx.clearRect(0, 0, w, h);
        snapCtx.fillStyle = '#13161C';
        snapCtx.fillRect(0, 0, w, h);

        if (video && video.readyState >= 2) {
          snapCtx.save();
          if (state.facing === 'front') {
            snapCtx.translate(w, 0);
            snapCtx.scale(-1, 1);
          }
          snapCtx.drawImage(video, 0, 0, w, h);
          snapCtx.restore();
        }
        if (includeOverlay && canvas && canvas.width > 0 && canvas.height > 0) {
          snapCtx.drawImage(canvas, 0, 0, w, h);
        }
        const dataUrl = snapCanvas.toDataURL('image/jpeg', 0.58);
        const freshPx = readMirroredCanvasPixels();
        const freshRoi = state.lastAuthFaceBox || detectSkinFaceRoi(freshPx);
        const descriptor = computePixelDescriptor(freshRoi, state.lastAuthYaw, freshPx);
        postToRN({ type: 'SNAPSHOT_CAPTURED', reqId, dataUrl, descriptor });
      } catch (err) {
        postToRN({ type: 'SNAPSHOT_CAPTURED', reqId, dataUrl: '', descriptor: null, error: String(err) });
      }
    };

    function scheduleVoiceRestart(delayMs = 250) {
      if (voiceRestartTimer) clearTimeout(voiceRestartTimer);
      voiceRestartTimer = setTimeout(() => {
        voiceRestartTimer = null;
        if (state.voiceEnabled && !voiceStarted) startVoiceRecognition();
      }, delayMs);
    }

    function startVoiceRecognition() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        postToRN({ type: 'VOICE_STATUS', available: false, active: false, phrase: 'UNAVAILABLE' });
        return;
      }
      if (!state.voiceEnabled || voiceStarted) return;
      if (voiceRestartTimer) {
        clearTimeout(voiceRestartTimer);
        voiceRestartTimer = null;
      }

      try {
        recognition = new SpeechRec();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = 'en-US';

        recognition.onstart = () => {
          voiceStarted = true;
          postToRN({ type: 'VOICE_STATUS', available: true, active: true });
        };

        recognition.onresult = (event) => {
          let latest = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            latest += ' ' + event.results[i][0].transcript;
          }
          const clean = latest.trim().toLowerCase();
          if (!clean) return;
          const isFinal = Boolean(event.results[event.results.length - 1] && event.results[event.results.length - 1].isFinal);

          postToRN({ type: 'VOICE_STATUS', available: true, active: true, phrase: clean, isFinal });

          const now = Date.now();
          const commands = [
            { match: ['switch pc', 'air mouse'], cmd: 'SWITCH_PC' },
            { match: ['guard mode'], cmd: 'GUARD_MODE' },
            { match: ['teleport'], cmd: 'TELEPORT' },
            { match: ['next tab'], cmd: 'TAB_NEXT' },
            { match: ['previous tab', 'prev tab'], cmd: 'TAB_PREV' },
            { match: ['click'], cmd: 'CLICK' },
          ];

          for (const item of commands) {
            if (item.match.some((kw) => clean.includes(kw))) {
              if (lastVoiceTrigger.cmd !== item.cmd || now - lastVoiceTrigger.ts > 1600) {
                lastVoiceTrigger = { cmd: item.cmd, ts: now };
                postToRN({ type: 'VOICE_COMMAND', command: item.cmd, phrase: clean });
              }
              break;
            }
          }
        };

        recognition.onerror = (ev) => {
          voiceStarted = false;
          if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) {
            postToRN({ type: 'VOICE_STATUS', available: false, active: false, phrase: ev.error });
          } else if (state.voiceEnabled) {
            scheduleVoiceRestart(250);
          }
        };

        recognition.onend = () => {
          voiceStarted = false;
          if (state.voiceEnabled) {
            scheduleVoiceRestart(250);
          } else {
            postToRN({ type: 'VOICE_STATUS', available: true, active: false });
          }
        };

        recognition.start();
      } catch (_err) {
        voiceStarted = false;
        if (state.voiceEnabled) {
          scheduleVoiceRestart(250);
        } else {
          postToRN({ type: 'VOICE_STATUS', available: false, active: false });
        }
      }
    }

    function stopVoiceRecognition() {
      if (voiceRestartTimer) {
        clearTimeout(voiceRestartTimer);
        voiceRestartTimer = null;
      }
      if (recognition) {
        try { recognition.stop(); } catch (_e) {}
      }
      voiceStarted = false;
      postToRN({ type: 'VOICE_STATUS', available: Boolean(window.SpeechRecognition || window.webkitSpeechRecognition), active: false });
    }

    window.setSadVisorConfig = function(cfg) {
      if (!cfg) return;
      if (cfg.mode) state.mode = cfg.mode;
      if (typeof cfg.fps === 'number') state.fps = cfg.fps;
      if (typeof cfg.authActive === 'boolean') state.authActive = cfg.authActive;
      if (typeof cfg.authHighlightIndex === 'boolean') state.authHighlightIndex = cfg.authHighlightIndex;
      if (typeof cfg.sensitivity === 'number') state.sensitivity = cfg.sensitivity;
      if (cfg.facing && cfg.facing !== state.facing) {
        state.facing = cfg.facing;
        video.style.transform = state.facing === 'front' ? 'scaleX(-1)' : 'none';
        initCamera(state.facing).catch((err) => {
          postToRN({ type: 'CAMERA_ERROR', message: String(err) });
        });
      }
      if (typeof cfg.voiceEnabled === 'boolean') {
        const changed = state.voiceEnabled !== cfg.voiceEnabled;
        state.voiceEnabled = cfg.voiceEnabled;
        if (changed) {
          if (state.voiceEnabled) startVoiceRecognition();
          else stopVoiceRecognition();
        }
      }
    };

    function dist2D(a, b) {
      return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));
    }

    function clamp01(v) {
      return Math.max(0, Math.min(1, v));
    }

    function isInsideUpperFaceZone(mx, my) {
      return mx >= 0.30 && mx <= 0.70 && my >= 0.10 && my <= 0.52;
    }

    function isValidHandCluster(lm, handScore) {
      if (!lm || lm.length < 21) return false;
      const palmW = Math.hypot((1 - lm[5].x) - (1 - lm[17].x), lm[5].y - lm[17].y);
      if (palmW < 0.032) return false;
      if (!state.hadHand) {
        const cx = ((1 - lm[0].x) + (1 - lm[5].x) + (1 - lm[9].x) + (1 - lm[17].x)) / 4;
        const cy = (lm[0].y + lm[5].y + lm[9].y + lm[17].y) / 4;
        const tx = 1 - lm[8].x;
        const ty = lm[8].y;
        if (isInsideUpperFaceZone(cx, cy) && isInsideUpperFaceZone(tx, ty) && (handScore || 0) < 0.65) {
          return false;
        }
      }
      return true;
    }

    const PALM_SET = new Set([0, 1, 2, 5, 9, 13, 17]);
    function applyLandmarkEMA(lm) {
      const mirrored = [];
      for (let i = 0; i < lm.length; i++) {
        const rx = 1 - lm[i].x;
        const ry = lm[i].y;
        if (!state.emaLandmarks) {
          mirrored.push([rx, ry]);
        } else {
          const a = PALM_SET.has(i) ? 0.42 : 0.58;
          mirrored.push([
            state.emaLandmarks[i][0] * (1 - a) + rx * a,
            state.emaLandmarks[i][1] * (1 - a) + ry * a,
          ]);
        }
      }
      state.emaLandmarks = mirrored;
      const palmX = (mirrored[0][0] + mirrored[5][0] + mirrored[9][0] + mirrored[17][0]) / 4;
      const palmY = (mirrored[0][1] + mirrored[5][1] + mirrored[9][1] + mirrored[17][1]) / 4;
      state.emaPalmX = state.emaPalmX * 0.58 + palmX * 0.42;
      state.emaPalmY = state.emaPalmY * 0.58 + palmY * 0.42;
      state.emaTipX = mirrored[8][0];
      state.emaTipY = mirrored[8][1];
      return mirrored;
    }

    function mapActiveZone(val) {
      return clamp01((val - 0.18) / 0.64);
    }

    function extractFaceRatio(lm) {
      if (!lm || lm.length < 455) return null;
      const dEye = dist2D(lm[33], lm[263]);
      const dBridgeChin = dist2D(lm[6], lm[152]);
      const dMouth = dist2D(lm[61], lm[291]);
      const dFaceW = Math.max(0.001, dist2D(lm[234], lm[454]));
      const dFaceH = Math.max(0.001, dist2D(lm[10], lm[152]));
      return {
        interOcular: Number((dEye / dFaceW).toFixed(4)),
        bridgeToChin: Number((dBridgeChin / dFaceH).toFixed(4)),
        mouthWidth: Number((dMouth / dFaceW).toFixed(4)),
      };
    }

    function isFingerExtended(lm, tipIdx, pipIdx, mcpIdx) {
      return lm[tipIdx].y < lm[pipIdx].y && dist2D(lm[0], lm[tipIdx]) > dist2D(lm[0], lm[mcpIdx]) * 1.15;
    }

    function extractHandMetrics(lm, rawHandedness) {
      if (!lm || lm.length < 21) return null;
      const handedness = rawHandedness === 'Left' ? 'Right' : rawHandedness === 'Right' ? 'Left' : rawHandedness;

      const idxUp = lm[8].y < lm[6].y && lm[7].y < lm[6].y;
      const midUp = isFingerExtended(lm, 12, 10, 9);
      const ringUp = isFingerExtended(lm, 16, 14, 13);
      const pinkyUp = isFingerExtended(lm, 20, 18, 17);
      const thumbOut = dist2D(lm[4], lm[17]) > dist2D(lm[3], lm[17]) * 1.05;

      const palmWidth = Math.max(0.001, dist2D(lm[5], lm[17]));
      const r56 = Number((dist2D(lm[5], lm[6]) / palmWidth).toFixed(4));
      const r67 = Number((dist2D(lm[6], lm[7]) / palmWidth).toFixed(4));
      const r78 = Number((dist2D(lm[7], lm[8]) / palmWidth).toFixed(4));

      return {
        handedness,
        idxUp,
        midUp,
        ringUp,
        pinkyUp,
        thumbOut,
        pinchIndexDist: dist2D(lm[4], lm[8]),
        pinchPinkyDist: dist2D(lm[4], lm[20]),
        indexRatio: { r56, r67, r78, palmWidth: Number(palmWidth.toFixed(4)) },
      };
    }

    function drawFaceBrackets(faces, w, h) {
      for (const lm of faces) {
        let minX = 1, maxX = 0, minY = 1, maxY = 0;
        for (let i = 0; i < lm.length; i += 4) {
          const mx = 1 - lm[i].x;
          const my = lm[i].y;
          if (mx < minX) minX = mx;
          if (mx > maxX) maxX = mx;
          if (my < minY) minY = my;
          if (my > maxY) maxY = my;
        }
        const x1 = minX * w - 10;
        const y1 = minY * h - 10;
        const x2 = maxX * w + 10;
        const y2 = maxY * h + 10;
        const c = 16;

        ctx.strokeStyle = faces.length >= 2 ? '#E57373' : '#4DB6AC';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(x1, y1 + c); ctx.lineTo(x1, y1); ctx.lineTo(x1 + c, y1);
        ctx.moveTo(x2 - c, y1); ctx.lineTo(x2, y1); ctx.lineTo(x2, y1 + c);
        ctx.moveTo(x1, y2 - c); ctx.lineTo(x1, y2); ctx.lineTo(x1 + c, y2);
        ctx.moveTo(x2 - c, y2); ctx.lineTo(x2, y2); ctx.lineTo(x2, y2 - c);
        ctx.stroke();
      }
    }

    function drawMotionTrail(w, h) {
      const pts = state.trailPoints;
      if (!pts || pts.length < 2) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const ratio = i / pts.length;
        ctx.strokeStyle = 'rgba(0, 229, 255, ' + (ratio * 0.72).toFixed(2) + ')';
        ctx.lineWidth = 1.2 + ratio * 3.6;
        ctx.shadowColor = '#00E5FF';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(p0.x * w, p0.y * h);
        ctx.lineTo(p1.x * w, p1.y * h);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawHandReticle(lm, w, h, nowMs) {
      if (!lm || state.mode !== 'PC_MOUSE' || state.authActive) return;
      const tipX = (1 - lm[8].x) * w;
      const tipY = lm[8].y * h;
      const flashing = nowMs < state.flash.until;
      const activeColor = state.isDragging
        ? '#FFB300'
        : flashing
        ? state.flash.color
        : '#00E5FF';
      const ringR = flashing || state.isDragging ? 22 : 16;

      ctx.save();
      ctx.strokeStyle = activeColor;
      ctx.shadowColor = activeColor;
      ctx.shadowBlur = flashing || state.isDragging ? 16 : 9;
      ctx.lineWidth = flashing || state.isDragging ? 2.6 : 1.8;

      // Outer segmented target ring
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.arc(tipX, tipY, ringR, (nowMs / 420) % (Math.PI * 2), ((nowMs / 420) % (Math.PI * 2)) + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner precision ring
      ctx.beginPath();
      ctx.arc(tipX, tipY, 7, 0, Math.PI * 2);
      ctx.stroke();

      // Laser crosshair hairlines with center gap
      const arm = ringR + 12;
      const gap = 9;
      ctx.beginPath();
      ctx.moveTo(tipX - arm, tipY); ctx.lineTo(tipX - gap, tipY);
      ctx.moveTo(tipX + gap, tipY); ctx.lineTo(tipX + arm, tipY);
      ctx.moveTo(tipX, tipY - arm); ctx.lineTo(tipX, tipY - gap);
      ctx.moveTo(tipX, tipY + gap); ctx.lineTo(tipX, tipY + arm);
      ctx.stroke();

      // Center laser dot
      ctx.fillStyle = activeColor;
      ctx.beginPath();
      ctx.arc(tipX, tipY, 3, 0, Math.PI * 2);
      ctx.fill();

      if (flashing && state.flash.label) {
        ctx.font = 'bold 10px monospace';
        ctx.fillStyle = activeColor;
        ctx.fillText(state.flash.label, tipX + ringR + 6, tipY - 6);
      }
      ctx.restore();
    }

    function drawHandSkeleton(hands, w, h, highlightIndex) {
      for (const lm of hands) {
        ctx.strokeStyle = 'rgba(77, 182, 172, 0.78)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          const ax = (1 - lm[a].x) * w;
          const ay = lm[a].y * h;
          const bx = (1 - lm[b].x) * w;
          const by = lm[b].y * h;
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
        ctx.stroke();

        if (highlightIndex) {
          ctx.strokeStyle = '#F4A261';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          for (const idx of [5, 6, 7, 8]) {
            const px = (1 - lm[idx].x) * w;
            const py = lm[idx].y * h;
            if (idx === 5) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }

        for (let i = 0; i < lm.length; i++) {
          const px = (1 - lm[i].x) * w;
          const py = lm[i].y * h;
          const isIndexChain = i >= 5 && i <= 8;
          if (highlightIndex && isIndexChain) {
            ctx.fillStyle = '#F4A261';
            ctx.beginPath();
            ctx.arc(px, py, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#13161C';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          } else {
            ctx.fillStyle = i === 8 || i === 4 ? '#F4A261' : '#4DB6AC';
            ctx.beginPath();
            ctx.arc(px, py, i === 8 ? 5 : 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    function drawGestureBadge(text, w) {
      if (!text || state.authActive || state.mode !== 'PC_MOUSE') return;
      ctx.font = 'bold 11px monospace';
      const padX = 10;
      const tw = ctx.measureText(text).width;
      const bw = tw + padX * 2;
      const bx = w - bw - 10;
      const by = 10;
      ctx.fillStyle = 'rgba(28, 32, 41, 0.92)';
      ctx.strokeStyle = '#F4A261';
      ctx.lineWidth = 2;
      ctx.fillRect(bx, by, bw, 24);
      ctx.strokeRect(bx, by, bw, 24);
      ctx.fillStyle = '#F4A261';
      ctx.fillText(text, bx + padX, by + 16);
    }

    async function initCamera(facingModeChoice) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('mediaDevices.getUserMedia unavailable');
      }
      if (video.srcObject) {
        try {
          video.srcObject.getTracks().forEach((t) => t.stop());
        } catch (_e) {}
      }
      const fm = (facingModeChoice || state.facing) === 'back' ? 'environment' : 'user';
      video.style.transform = fm === 'user' ? 'scaleX(-1)' : 'none';
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: fm, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      video.srcObject = stream;
      await new Promise((resolve) => {
        video.onloadedmetadata = () => resolve();
      });
      await video.play();
      statusEl.textContent = '[+] CAM LIVE // LOADING AI';
      postToRN({ type: 'CAMERA_READY' });
    }

    async function initMediaPipe() {
      const visionMod = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const { FilesetResolver, FaceLandmarker, HandLandmarker } = visionMod;
      const wasmFiles = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
      );

      async function createWithFallback(createFn) {
        try {
          return await createFn('GPU');
        } catch (_gpuErr) {
          return await createFn('CPU');
        }
      }

      faceLandmarker = await createWithFallback((delegate) =>
        FaceLandmarker.createFromOptions(wasmFiles, {
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
            delegate,
          },
          runningMode: 'VIDEO',
          numFaces: 3,
        })
      );

      handLandmarker = await createWithFallback((delegate) =>
        HandLandmarker.createFromOptions(wasmFiles, {
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
            delegate,
          },
          runningMode: 'VIDEO',
          numHands: 1,
          minHandDetectionConfidence: 0.42,
          minTrackingConfidence: 0.4,
          minHandPresenceConfidence: 0.42,
        })
      );

      statusEl.textContent = '[+] MEDIAPIPE ARMED';
      statusEl.classList.add('ok');
      postToRN({ type: 'MEDIAPIPE_READY' });
    }

    function processAirMouseGestures(lm, handInfo, nowMs, smoothedTip) {
      // Mirrored EMA-smoothed X/Y so moving hand right glides cursor right smoothly
      const rawX = smoothedTip ? smoothedTip[0] : (1.0 - lm[8].x);
      const rawY = smoothedTip ? smoothedTip[1] : lm[8].y;
      const nx = Number(mapActiveZone(rawX).toFixed(3));
      const ny = Number(mapActiveZone(rawY).toFixed(3));

      const isFist = !handInfo.idxUp && !handInfo.midUp && !handInfo.ringUp && !handInfo.pinkyUp && handInfo.pinchIndexDist >= 0.065;
      const isOpenPalm = handInfo.idxUp && handInfo.midUp && handInfo.ringUp && handInfo.pinkyUp && handInfo.thumbOut && handInfo.pinchIndexDist >= 0.07;
      const isThreeFingers = handInfo.idxUp && handInfo.midUp && handInfo.ringUp && !handInfo.pinkyUp && handInfo.pinchIndexDist >= 0.065;
      const isOneFinger = handInfo.idxUp && !handInfo.midUp && !handInfo.ringUp && !handInfo.pinkyUp;

      // 1. Fist -> Open Palm (HAND_THROW)
      if (isFist) {
        state.lastFistTs = nowMs;
        state.gestureBadge = 'FIST ARMED';
      }
      if (isOpenPalm && state.lastFistTs > 0 && nowMs - state.lastFistTs < 950 && nowMs - state.lastThrowTs > 1800) {
        state.lastThrowTs = nowMs;
        state.lastFistTs = 0;
        state.palmHoldStart = 0;
        state.gestureBadge = 'HAND THROW!';
        postToRN({ type: 'HAND_THROW' });
        return;
      }

      // 2. Precision Pinch State Machine (Cursor Freeze -> Swipe Tabs / Single Click / >550ms Drag)
      if (handInfo.pinchIndexDist < 0.065) {
        if (!state.pinchActive) {
          // Immediately freeze cursor at pinch-start position
          state.pinchActive = true;
          state.pinchStartTs = nowMs;
          state.pinchStartX = rawX;
          state.pinchedTight = handInfo.pinchIndexDist < 0.055;
          state.tabSwipedThisPinch = false;
          state.isDragging = false;
        }

        if (handInfo.pinchIndexDist < 0.055) {
          state.pinchedTight = true;
        }

        const dx = rawX - state.pinchStartX;

        // Pinch + Swipe Left/Right (dist < 0.055) => Switch Browser Tabs once per pinch
        if (handInfo.pinchIndexDist < 0.055 && !state.tabSwipedThisPinch && !state.isDragging) {
          if (dx > 0.09) {
            state.tabSwipedThisPinch = true;
            state.gestureBadge = 'PINCH -> TAB NEXT';
            state.flash = { label: 'TAB_NEXT', color: '#00E5FF', until: nowMs + 520 };
            postToRN({ type: 'TAB_NEXT' });
            return;
          } else if (dx < -0.09) {
            state.tabSwipedThisPinch = true;
            state.gestureBadge = 'PINCH -> TAB PREV';
            state.flash = { label: 'TAB_PREV', color: '#00E5FF', until: nowMs + 520 };
            postToRN({ type: 'TAB_PREV' });
            return;
          }
        }

        if (state.tabSwipedThisPinch) {
          state.gestureBadge = 'TAB LOCKED (OPEN)';
          return;
        }

        // Pinch & Hold (> 550ms) => Unfreeze cursor for Drag & Drop
        const heldMs = nowMs - state.pinchStartTs;
        if (heldMs > 550) {
          if (!state.isDragging) {
            state.isDragging = true;
            state.flash = { label: 'DRAG', color: '#FFB300', until: nowMs + 600 };
            postToRN({ type: 'DRAG_START' });
          }
          state.gestureBadge = 'DRAG HOLD';
          if (nowMs - state.lastCursorPostTs >= 40) {
            if (Math.hypot(nx - state.lastNx, ny - state.lastNy) >= 0.006) {
              state.lastNx = nx;
              state.lastNy = ny;
              state.lastCursorPostTs = nowMs;
              postToRN({ type: 'CURSOR', x: nx, y: ny });
            }
          }
        } else {
          state.gestureBadge = 'PINCH FREEZE';
        }
        return;
      } else if (state.pinchActive) {
        // Released pinch
        const heldMs = nowMs - state.pinchStartTs;
        const dx = Math.abs(rawX - state.pinchStartX);

        if (state.isDragging) {
          state.gestureBadge = 'DRAG DROP';
          postToRN({ type: 'DRAG_END' });
        } else if (
          !state.tabSwipedThisPinch &&
          state.pinchedTight &&
          heldMs <= 500 &&
          dx <= 0.09 &&
          nowMs - state.lastClickTs >= 700
        ) {
          state.lastClickTs = nowMs;
          state.gestureBadge = 'SINGLE CLICK';
          state.flash = { label: 'CLICK', color: '#00E5FF', until: nowMs + 440 };
          postToRN({ type: 'CLICK' });
        }

        state.pinchActive = false;
        state.pinchedTight = false;
        state.tabSwipedThisPinch = false;
        state.isDragging = false;
        state.pinchStartTs = 0;
      }

      // 3. Thumb (4) + Pinky (20) Pinch -> Right Click (800ms cooldown)
      if (handInfo.pinchPinkyDist < 0.045 && nowMs - state.lastRightClickTs >= 800) {
        state.lastRightClickTs = nowMs;
        state.gestureBadge = 'RIGHT CLICK';
        state.flash = { label: 'R-CLK', color: '#FFB300', until: nowMs + 500 };
        postToRN({ type: 'RIGHT_CLICK' });
        return;
      }

      // 4. Open Palm (all 5 fingers extended for 700ms) -> MEDIA_TOGGLE
      if (isOpenPalm) {
        if (!state.palmHoldStart) state.palmHoldStart = nowMs;
        state.gestureBadge = 'OPEN PALM';
        if (nowMs - state.palmHoldStart >= 700 && nowMs - state.lastMediaTs > 1600) {
          state.lastMediaTs = nowMs;
          state.palmHoldStart = 0;
          state.gestureBadge = 'MEDIA TOGGLE';
          postToRN({ type: 'MEDIA_TOGGLE' });
        }
        return;
      } else {
        state.palmHoldStart = 0;
      }

      // 5. 3 Fingers Up + vertical movement -> SCROLL
      if (isThreeFingers) {
        state.gestureBadge = '3-FINGER SCROLL';
        if (state.threeFingerLastY === null) {
          state.threeFingerLastY = rawY;
        } else {
          const dy = rawY - state.threeFingerLastY;
          if (Math.abs(dy) > 0.025 && nowMs - state.lastScrollTs > 150) {
            state.lastScrollTs = nowMs;
            state.threeFingerLastY = rawY;
            postToRN({ type: 'SCROLL', dy: dy > 0 ? -3 : 3 });
          }
        }
        return;
      } else {
        state.threeFingerLastY = null;
      }

      // 6. 1 Finger Extended -> CURSOR (40Hz / 25ms, alpha = 0.65 EMA, < 1.2px micro-jitter deadzone)
      if (isOneFinger) {
        state.gestureBadge = 'CURSOR (' + state.sensitivity.toFixed(2) + 'x)';
        const emaAlpha = 0.65;
        state.cursorEmaX = state.cursorEmaX == null ? nx : state.cursorEmaX * (1 - emaAlpha) + nx * emaAlpha;
        state.cursorEmaY = state.cursorEmaY == null ? ny : state.cursorEmaY * (1 - emaAlpha) + ny * emaAlpha;
        const sx = Number(state.cursorEmaX.toFixed(4));
        const sy = Number(state.cursorEmaY.toFixed(4));
        if (nowMs - state.lastCursorPostTs >= 25) {
          const dPx = Math.hypot((sx - state.lastNx) * 1920, (sy - state.lastNy) * 1080);
          if (dPx >= 1.2) {
            state.lastNx = sx;
            state.lastNy = sy;
            state.lastCursorPostTs = nowMs;
            postToRN({ type: 'CURSOR', x: sx, y: sy });
          }
        }
      } else if (!isFist) {
        state.cursorEmaX = null;
        state.cursorEmaY = null;
        state.gestureBadge = 'CURSOR READY';
      }
    }

    function loop(now) {
      requestAnimationFrame(loop);
      if (!video || video.readyState < 2) return;

      const intervalMs = state.authActive
        ? 33
        : state.mode === 'PC_MOUSE'
        ? 32
        : Math.max(45, Math.round(1000 / Math.max(1, state.fps || 3)));
      if (now - state.lastProcessTs < intervalMs) return;
      state.lastProcessTs = now;

      const w = canvas.width = video.clientWidth || 320;
      const h = canvas.height = video.clientHeight || 240;
      ctx.clearRect(0, 0, w, h);

      const needFace = state.authActive || state.mode === 'GUARD' || state.mode === 'TELEPORT' || state.mode === 'PC_MOUSE';
      const needHand = state.authActive || state.mode === 'PC_MOUSE';

      let faces = [];
      let hands = [];
      let handInfo = null;
      let handScore = 0;

      try {
        if (needFace && faceLandmarker) {
          const fRes = faceLandmarker.detectForVideo(video, now);
          faces = fRes && fRes.faceLandmarks ? fRes.faceLandmarks : [];
        }

        if (needHand && handLandmarker) {
          const hRes = handLandmarker.detectForVideo(video, now);
          hands = hRes && hRes.landmarks ? hRes.landmarks : [];
          if (hands.length > 0) {
            const hdObj = hRes.handednesses && hRes.handednesses[0] && hRes.handednesses[0][0];
            const rawHand = hdObj ? hdObj.categoryName : 'Right';
            handScore = hdObj && typeof hdObj.score === 'number' ? hdObj.score : 0.6;
            handInfo = extractHandMetrics(hands[0], rawHand);
          }
        }
      } catch (_detErr) {}

      if (state.authActive) {
        let authFaceBox = null;
        let faceTurn = 'NONE';
        let mpYawVal = 0;
        let detectedFaceCount = faces.length;

        if (faces.length > 0) {
          const flm = faces[0];
          let minX = 1, minY = 1, maxX = 0, maxY = 0;
          for (let i = 0; i < flm.length; i += 4) {
            const mx = 1 - flm[i].x;
            const my = flm[i].y;
            if (mx < minX) minX = mx;
            if (mx > maxX) maxX = mx;
            if (my < minY) minY = my;
            if (my > maxY) maxY = my;
          }
          const bx1 = Math.max(0.06, minX - 0.04);
          const by1 = Math.max(0.06, minY - 0.04);
          const bx2 = Math.min(0.94, maxX + 0.04);
          const by2 = Math.min(0.94, maxY + 0.04);
          const noseX = 1 - flm[4].x;
          const leftCheekX = 1 - flm[234].x;
          const rightCheekX = 1 - flm[454].x;
          const faceMid = (leftCheekX + rightCheekX) / 2;
          const rawYaw = (noseX - faceMid) / Math.max(0.05, Math.abs(rightCheekX - leftCheekX));
          mpYawVal = Math.max(-0.55, Math.min(0.55, rawYaw * 1.35));

          authFaceBox = {
            x1: Number(bx1.toFixed(3)),
            y1: Number(by1.toFixed(3)),
            x2: Number(bx2.toFixed(3)),
            y2: Number(by2.toFixed(3)),
            cx: Number(((bx1 + bx2) * 0.5).toFixed(3)),
            cy: Number(((by1 + by2) * 0.5).toFixed(3)),
            w: Number((bx2 - bx1).toFixed(3)),
            h: Number((by2 - by1).toFixed(3)),
            yawAngle: Number(mpYawVal.toFixed(4)),
          };
          faceTurn = mpYawVal > 0.05 ? 'RIGHT' : mpYawVal < -0.05 ? 'LEFT' : 'CENTER';
        }

        const nowMsAuth = Date.now();
        if (!state.lastDescTs || nowMsAuth - state.lastDescTs >= 250) {
          state.lastDescTs = nowMsAuth;
          const pxPack = readMirroredCanvasPixels();
          if (!authFaceBox) {
            const skinRoi = detectSkinFaceRoi(pxPack);
            if (skinRoi) {
              authFaceBox = skinRoi;
              mpYawVal = skinRoi.yawAngle || 0;
              detectedFaceCount = 1;
              faceTurn = mpYawVal > 0.05 ? 'RIGHT' : mpYawVal < -0.05 ? 'LEFT' : 'CENTER';
            }
          }
          state.lastSkinFaceBox = authFaceBox;
          state.lastPixelDesc = computePixelDescriptor(authFaceBox, mpYawVal, pxPack);
        } else if (!authFaceBox && state.lastSkinFaceBox) {
          authFaceBox = state.lastSkinFaceBox;
          mpYawVal = authFaceBox.yawAngle || 0;
          detectedFaceCount = 1;
          faceTurn = mpYawVal > 0.05 ? 'RIGHT' : mpYawVal < -0.05 ? 'LEFT' : 'CENTER';
        }

        state.lastAuthFaceBox = authFaceBox;
        state.lastAuthYaw = mpYawVal;

        let packedHand = null;
        if (handInfo && hands[0]) {
          const emaPts = applyLandmarkEMA(hands[0]);
          packedHand = [];
          for (let i = 0; i < emaPts.length; i++) {
            packedHand.push([Number(emaPts[i][0].toFixed(3)), Number(emaPts[i][1].toFixed(3))]);
          }
        } else {
          state.emaLandmarks = null;
        }

        if (now - state.lastPostTs >= 55) {
          state.lastPostTs = now;
          postToRN({
            type: 'BIOMETRIC_FRAME',
            faceCount: detectedFaceCount,
            faceTurn,
            yawAngle: state.lastPixelDesc ? state.lastPixelDesc.yawAngle : Number(mpYawVal.toFixed(4)),
            yawOffset: state.lastPixelDesc ? state.lastPixelDesc.yawOffset : Number(mpYawVal.toFixed(4)),
            faceBox: authFaceBox,
            descriptor: state.lastPixelDesc || null,
            faceRatio: faces.length > 0 ? extractFaceRatio(faces[0]) : null,
            handDetected: Boolean(packedHand),
            handedness: handInfo ? handInfo.handedness : null,
            landmarks: packedHand,
            pinchActive: Boolean(handInfo && handInfo.pinchIndexDist < 0.058),
            indexExtended: handInfo ? handInfo.idxUp : false,
            indexRatio: handInfo ? handInfo.indexRatio : null,
          });
        }
        return;
      }

      if (state.mode === 'GUARD' || state.mode === 'TELEPORT') {
        if (now - state.lastPostTs >= 250) {
          state.lastPostTs = now;
          postToRN({ type: 'GUARD_TELEMETRY', faceCount: faces.length });
        }
      }

      if (state.mode === 'PC_MOUSE') {
        const nowMs = Date.now();
        const candidateLm = hands[0];
        const validCluster = Boolean(handInfo && candidateLm && isValidHandCluster(candidateLm, handScore));
        if (validCluster) {
          state.validHandStreak += 1;
        } else {
          state.validHandStreak = 0;
        }

        if (validCluster && state.validHandStreak >= 2) {
          state.hadHand = true;
          const emaPts = applyLandmarkEMA(candidateLm);
          processAirMouseGestures(candidateLm, handInfo, nowMs, emaPts[8]);

          if (nowMs - state.lastPostTs >= 42) {
            state.lastPostTs = nowMs;
            const packed = [];
            for (let i = 0; i < emaPts.length; i++) {
              packed.push([
                Number(emaPts[i][0].toFixed(3)),
                Number(emaPts[i][1].toFixed(3)),
              ]);
            }
            postToRN({
              type: 'HAND_FRAME',
              confirmed: true,
              landmarks: packed,
              pinchActive: Boolean(handInfo.pinchIndexDist < 0.058),
            });
          }
        } else {
          if (state.isDragging) {
            state.isDragging = false;
            postToRN({ type: 'DRAG_END' });
          }
          if (state.hadHand) {
            state.hadHand = false;
            postToRN({ type: 'HAND_LOST' });
          }
          state.emaLandmarks = null;
          state.trailPoints = [];
          state.pinchActive = false;
          state.pinchedTight = false;
          state.tabSwipedThisPinch = false;
          state.pinchStartTs = 0;
          state.threeFingerLastY = null;
          state.palmHoldStart = 0;
          state.gestureBadge = 'NO HAND';
        }
      } else {
        state.validHandStreak = 0;
        state.prevCandidateWrist = null;
        state.trailPoints = [];
      }
    }

    (async () => {
      try {
        await initCamera();
        if (state.voiceEnabled) startVoiceRecognition();
        initMediaPipe().catch((err) => {
          statusEl.textContent = '[!] CAM LIVE (AI OFFLINE)';
          postToRN({ type: 'MEDIAPIPE_ERROR', message: String(err) });
        });
        requestAnimationFrame(loop);
      } catch (camErr) {
        statusEl.textContent = '[!] CAMERA BLOCKED';
        postToRN({ type: 'CAMERA_ERROR', message: String(camErr) });
      }
    })();
  </script>
</body>
</html>`;

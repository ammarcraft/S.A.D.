/**
 * Biometric template hashing & matching utilities for Dual-State Face
 * (with/without glasses) and Left/Right Index phalanx signatures.
 */

export function computeSignatureHash(prefix, values) {
  const nums = (values || []).map((v) => Math.round((Number(v) || 0) * 1000));
  let acc = 2166136261;
  for (let i = 0; i < nums.length; i++) {
    acc ^= nums[i];
    acc = Math.imul(acc, 16777619);
  }
  const hex = (acc >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 6);
  return `${prefix}-${hex}`;
}

export function buildFaceTemplate(faceRatio, prefix) {
  if (!faceRatio) return null;
  const interOcular = Number((faceRatio.interOcular || 0).toFixed(4));
  const bridgeToChin = Number((faceRatio.bridgeToChin || 0).toFixed(4));
  const mouthWidth = Number((faceRatio.mouthWidth || 0).toFixed(4));
  return {
    interOcular,
    bridgeToChin,
    mouthWidth,
    hash: computeSignatureHash(prefix, [interOcular, bridgeToChin, mouthWidth]),
  };
}

export function buildIndexTemplate(indexRatio, handedness) {
  if (!indexRatio) return null;
  const r56 = Number((indexRatio.r56 || 0).toFixed(4));
  const r67 = Number((indexRatio.r67 || 0).toFixed(4));
  const r78 = Number((indexRatio.r78 || 0).toFixed(4));
  const palmWidth = Number((indexRatio.palmWidth || 0).toFixed(4));
  const prefix = handedness === 'Left' ? 'LI' : 'RI';
  return {
    handedness,
    r56,
    r67,
    r78,
    palmWidth,
    hash: computeSignatureHash(prefix, [r56, r67, r78]),
  };
}

export function faceDistance(a, b) {
  if (!a || !b) return Infinity;
  const d1 = Math.abs((a.interOcular || 0) - (b.interOcular || 0));
  const d2 = Math.abs((a.bridgeToChin || 0) - (b.bridgeToChin || 0));
  const d3 = Math.abs((a.mouthWidth || 0) - (b.mouthWidth || 0));
  return (d1 + d2 + d3) / 3;
}

export function matchFaceAgainstProfile(liveFaceRatio, profile) {
  if (!liveFaceRatio || !profile) return null;
  const dGlasses = profile.faceWithGlasses
    ? faceDistance(liveFaceRatio, profile.faceWithGlasses)
    : Infinity;
  const dBare = profile.faceWithoutGlasses
    ? faceDistance(liveFaceRatio, profile.faceWithoutGlasses)
    : Infinity;

  const threshold = 0.085;
  if (dGlasses <= dBare && dGlasses <= threshold) {
    return {
      matched: true,
      eyewearState: 'WITH_GLASSES',
      badge: 'VERIFIED: WITH GLASSES',
      distance: dGlasses,
    };
  }
  if (dBare <= threshold) {
    return {
      matched: true,
      eyewearState: 'BARE_FACE',
      badge: 'VERIFIED: BARE FACE',
      distance: dBare,
    };
  }
  return { matched: false, distance: Math.min(dGlasses, dBare) };
}

export function indexDistance(a, b) {
  if (!a || !b) return Infinity;
  const d1 = Math.abs((a.r56 || 0) - (b.r56 || 0));
  const d2 = Math.abs((a.r67 || 0) - (b.r67 || 0));
  const d3 = Math.abs((a.r78 || 0) - (b.r78 || 0));
  return (d1 + d2 + d3) / 3;
}

export function matchIndexAgainstProfile(liveIndexRatio, handedness, profile) {
  if (!liveIndexRatio || !profile) return { matched: false };
  const threshold = 0.14;

  const tryLeft =
    (!handedness || handedness === 'Left') && profile.leftIndexSignature
      ? indexDistance(liveIndexRatio, profile.leftIndexSignature)
      : Infinity;

  const tryRight =
    (!handedness || handedness === 'Right') && profile.rightIndexSignature
      ? indexDistance(liveIndexRatio, profile.rightIndexSignature)
      : Infinity;

  if (tryLeft <= tryRight && tryLeft <= threshold) {
    return { matched: true, hand: 'Left', distance: tryLeft };
  }
  if (tryRight <= threshold) {
    return { matched: true, hand: 'Right', distance: tryRight };
  }
  return { matched: false, distance: Math.min(tryLeft, tryRight) };
}

export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type GiftWorkflowStatus = 'draft' | 'pending_reward' | 'reward_verified' | 'published' | 'revoked';
export type RewardTxStatus = 'pending' | 'verified' | 'consumed' | 'failed' | 'expired';

export type RewardCustomData = {
  nonce: string;
  creatorId: string;
  experienceId: string;
};

export type VerifierKeyEntry = {
  keyId: number;
  pem: string;
  base64?: string;
};

export function encodeCustomData(data: RewardCustomData): string {
  return JSON.stringify({ n: data.nonce, c: data.creatorId, e: data.experienceId });
}

export function decodeCustomData(raw: string | null): RewardCustomData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { n?: unknown; c?: unknown; e?: unknown };
    if (
      typeof parsed.n === 'string' &&
      parsed.n.length >= 16 &&
      typeof parsed.c === 'string' &&
      UUID_ANY_RE.test(parsed.c) &&
      typeof parsed.e === 'string' &&
      UUID_ANY_RE.test(parsed.e)
    ) {
      return { nonce: parsed.n, creatorId: parsed.c, experienceId: parsed.e };
    }
    return null;
  } catch {
    return null;
  }
}

function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function pemToSpkiDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');
  return base64ToBytes(body);
}

/**
 * Converts a DER-encoded ECDSA signature (sequence of two integers r, s) into IEEE P1363 raw (r||s)
 * format required by Web Crypto SubtleCrypto ECDSA verification.
 */
export function derSignatureToP1363(der: Uint8Array, coordLen = 32): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1] & 0x80) {
    const lenBytes = der[1] & 0x7f;
    offset = 2 + lenBytes;
  }
  if (offset + 2 > der.length || der[offset] !== 0x02) return null;
  const rLen = der[offset + 1];
  const rStart = offset + 2;
  if (rStart + rLen > der.length) return null;

  const sTagIdx = rStart + rLen;
  if (sTagIdx + 2 > der.length || der[sTagIdx] !== 0x02) return null;
  const sLen = der[sTagIdx + 1];
  const sStart = sTagIdx + 2;
  if (sStart + sLen > der.length) return null;

  const out = new Uint8Array(coordLen * 2);
  const rSlice = der.subarray(rStart, rStart + rLen);
  const sSlice = der.subarray(sStart, sStart + sLen);

  const rTrim = rSlice[0] === 0 && rSlice.length > coordLen ? rSlice.subarray(rSlice.length - coordLen) : rSlice;
  const sTrim = sSlice[0] === 0 && sSlice.length > coordLen ? sSlice.subarray(sSlice.length - coordLen) : sSlice;
  if (rTrim.length > coordLen || sTrim.length > coordLen) return null;

  out.set(rTrim, coordLen - rTrim.length);
  out.set(sTrim, coordLen * 2 - sTrim.length);
  return out;
}

/**
 * Extracts the exact canonical query substring before `&signature=` as signed by Google SSV.
 */
export function extractGoogleSsvSignedPayload(rawQuery: string): { payload: string; signature: string; keyId: number } | null {
  const q = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  const sigMarker = '&signature=';
  const sigIdx = q.indexOf(sigMarker);
  if (sigIdx <= 0) return null;

  const payload = q.slice(0, sigIdx);
  const params = new URLSearchParams(q);
  const signature = params.get('signature') || '';
  const keyIdRaw = params.get('key_id') || '';
  const keyId = Number(keyIdRaw);
  if (!signature || !Number.isFinite(keyId) || keyId <= 0) return null;

  return { payload, signature, keyId };
}

/**
 * Cryptographically verifies a Google AdMob / Ad Manager SSV ECDSA-SHA256 callback signature.
 */
export async function verifyGoogleSsvSignature(
  rawQuery: string,
  keys: VerifierKeyEntry[],
  options?: { nowMs?: number; maxAgeMs?: number },
): Promise<{ ok: true; customData: RewardCustomData; transactionId: string; rewardItem: string; rewardAmount: number } | { ok: false; reason: string }> {
  const extracted = extractGoogleSsvSignedPayload(rawQuery);
  if (!extracted) {
    return { ok: false, reason: 'Missing SSV signature or key_id parameter.' };
  }

  const params = new URLSearchParams(rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery);
  const transactionId = (params.get('transaction_id') || '').trim();
  const timestampMs = Number(params.get('timestamp') || '0');
  const rewardItem = (params.get('reward_item') || 'gift_publish').trim().slice(0, 64);
  const rewardAmount = Number(params.get('reward_amount') || '1');
  const customData = decodeCustomData(params.get('custom_data'));

  if (!transactionId || transactionId.length > 160) {
    return { ok: false, reason: 'Invalid transaction_id.' };
  }
  if (!customData) {
    return { ok: false, reason: 'Invalid or unbound custom_data.' };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? 15 * 60 * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > maxAgeMs) {
    return { ok: false, reason: 'Expired SSV callback timestamp.' };
  }

  const keyEntry = keys.find(k => k.keyId === extracted.keyId);
  if (!keyEntry) {
    return { ok: false, reason: 'Unknown SSV verifier key_id.' };
  }

  try {
    const spki = pemToSpkiDer(keyEntry.pem);
    const cryptoKey = await crypto.subtle.importKey(
      'spki',
      spki.buffer as ArrayBuffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const derSig = base64ToBytes(extracted.signature);
    const rawSig = derSignatureToP1363(derSig, 32);
    if (!rawSig) {
      return { ok: false, reason: 'Malformed ECDSA signature.' };
    }
    const payloadBytes = new TextEncoder().encode(extracted.payload);
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      rawSig.buffer as ArrayBuffer,
      payloadBytes.buffer as ArrayBuffer,
    );
    if (!valid) {
      return { ok: false, reason: 'Invalid SSV signature.' };
    }
    return {
      ok: true,
      customData,
      transactionId,
      rewardItem,
      rewardAmount: Number.isFinite(rewardAmount) ? Math.max(1, Math.round(rewardAmount)) : 1,
    };
  } catch {
    return { ok: false, reason: 'SSV cryptographic verification failed.' };
  }
}

/**
 * Pure state-transition validator for publishing a gift after backend reward verification.
 */
export function validatePublishTransition(params: {
  actorId: string;
  experienceCreatorId: string;
  experienceStatus: GiftWorkflowStatus;
  txCreatorId: string;
  txExperienceId: string;
  experienceId: string;
  txStatus: RewardTxStatus;
  txExpiresAtMs: number;
  nowMs?: number;
}): { ok: true } | { ok: false; reason: string; status: number } {
  if (params.actorId !== params.experienceCreatorId || params.actorId !== params.txCreatorId) {
    return { ok: false, reason: 'You do not have permission to publish this gift.', status: 403 };
  }
  if (params.txExperienceId !== params.experienceId) {
    return { ok: false, reason: 'Reward transaction does not match this gift.', status: 400 };
  }
  if (params.experienceStatus === 'published') {
    return { ok: false, reason: 'This gift has already been published.', status: 409 };
  }
  if (params.experienceStatus === 'revoked') {
    return { ok: false, reason: 'Revoked gifts cannot be republished.', status: 409 };
  }
  if (params.txStatus === 'consumed') {
    return { ok: false, reason: 'This reward transaction has already been used.', status: 409 };
  }
  if (params.txStatus !== 'verified') {
    return { ok: false, reason: 'Reward verification has not completed yet.', status: 402 };
  }
  const nowMs = params.nowMs ?? Date.now();
  if (params.txExpiresAtMs <= nowMs) {
    return { ok: false, reason: 'This reward session has expired. Please watch an ad again.', status: 410 };
  }
  return { ok: true };
}

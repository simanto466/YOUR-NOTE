'use strict';

/**
 * Your Note — Cryptographic Vault Engine
 * Author: Simanto
 * License: MIT
 */

window.YN_CRYPTO = (() => {
  const PBKDF2_ITERATIONS = 600000;
  const SALT_BYTES = 32;
  const IV_BYTES = 12;
  const WRAPPED_DEK_BYTES = 48; // 32-byte key + 16-byte AES-GCM authentication tag
  const PAD_BLOCK_SIZE = 1024;
  const V1_AAD = new TextEncoder().encode('your-note-vault-v1');
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(value) {
    if (typeof value !== 'string' || !value.length) {
      throw new Error('Invalid base64 input');
    }
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  function wipeBytes(buffer) {
    if (buffer instanceof Uint8Array) {
      buffer.fill(0);
    }
  }

  function randomBytes(length) {
    const out = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += 65536) {
      const end = Math.min(offset + 65536, length);
      crypto.getRandomValues(out.subarray(offset, end));
    }
    return out;
  }

  /**
   * Pads arbitrary byte arrays with a 4-byte big-endian length header up to a multiple of 1024 bytes.
   */
  function padBytes(payloadBytes) {
    const totalNeeded = 4 + payloadBytes.length;
    const paddedLength = Math.ceil(totalNeeded / PAD_BLOCK_SIZE) * PAD_BLOCK_SIZE;
    const out = new Uint8Array(paddedLength);
    const tailLen = paddedLength - totalNeeded;
    if (tailLen > 0) {
      const noise = randomBytes(tailLen);
      out.set(noise, totalNeeded);
    }
    const view = new DataView(out.buffer);
    view.setUint32(0, payloadBytes.length, false);
    out.set(payloadBytes, 4);
    return out;
  }

  function unpadBytes(paddedBytes) {
    if (!(paddedBytes instanceof Uint8Array) || paddedBytes.length < 4) {
      throw new Error('Corrupted padded payload');
    }
    const view = new DataView(paddedBytes.buffer, paddedBytes.byteOffset, paddedBytes.byteLength);
    const actualLength = view.getUint32(0, false);
    if (actualLength > paddedBytes.length - 4) {
      throw new Error('Invalid payload length header');
    }
    return paddedBytes.subarray(4, 4 + actualLength);
  }

  async function deriveKEK(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
    const passwordBytes = encoder.encode(password);
    try {
      const material = await crypto.subtle.importKey(
        'raw',
        passwordBytes,
        'PBKDF2',
        false,
        ['deriveKey']
      );
      return await crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt: saltBytes,
          iterations,
          hash: 'SHA-256'
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    } finally {
      wipeBytes(passwordBytes);
    }
  }

  function createChaffSlot() {
    return {
      salt: bytesToBase64(randomBytes(SALT_BYTES)),
      wrapIv: bytesToBase64(randomBytes(IV_BYTES)),
      wrappedDek: bytesToBase64(randomBytes(WRAPPED_DEK_BYTES))
    };
  }

  async function buildRealSlot(password, slotIndex, existingRawDek = null) {
    const salt = randomBytes(SALT_BYTES);
    const rawDek = existingRawDek ? new Uint8Array(existingRawDek) : randomBytes(32);
    try {
      const kek = await deriveKEK(password, salt, PBKDF2_ITERATIONS);
      const wrapIv = randomBytes(IV_BYTES);
      const wrapAad = encoder.encode(`your-note-v2:slot-wrap:${slotIndex}`);
      const wrappedBuf = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: wrapIv, additionalData: wrapAad },
        kek,
        rawDek
      );
      const dek = await crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      // Deterministic opaque config record ID derived from rawDek so IndexedDB reveals no slot names
      const idSeed = new Uint8Array(rawDek.length + 7);
      idSeed.set(rawDek, 0);
      idSeed.set(encoder.encode(':nbmeta'), rawDek.length);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', idSeed));
      wipeBytes(idSeed);
      const metaHex = Array.from(digest.subarray(0, 16))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const notebooksRecordId = [
        metaHex.slice(0, 8),
        metaHex.slice(8, 12),
        metaHex.slice(12, 16),
        metaHex.slice(16, 20),
        metaHex.slice(20, 32)
      ].join('-');

      return {
        dek,
        notebooksRecordId,
        slot: {
          salt: bytesToBase64(salt),
          wrapIv: bytesToBase64(wrapIv),
          wrappedDek: bytesToBase64(new Uint8Array(wrappedBuf))
        }
      };
    } finally {
      wipeBytes(rawDek);
    }
  }

  async function tryUnlockSlot(password, slot, slotIndex, iterations = PBKDF2_ITERATIONS) {
    const salt = base64ToBytes(slot.salt);
    const wrapIv = base64ToBytes(slot.wrapIv);
    const wrappedDek = base64ToBytes(slot.wrappedDek);
    const kek = await deriveKEK(password, salt, iterations);
    const wrapAad = encoder.encode(`your-note-v2:slot-wrap:${slotIndex}`);
    const rawDekBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: wrapIv, additionalData: wrapAad },
      kek,
      wrappedDek
    );
    const rawDek = new Uint8Array(rawDekBuf);
    try {
      const dek = await crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      const idSeed = new Uint8Array(rawDek.length + 7);
      idSeed.set(rawDek, 0);
      idSeed.set(encoder.encode(':nbmeta'), rawDek.length);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', idSeed));
      wipeBytes(idSeed);
      const metaHex = Array.from(digest.subarray(0, 16))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const notebooksRecordId = [
        metaHex.slice(0, 8),
        metaHex.slice(8, 12),
        metaHex.slice(12, 16),
        metaHex.slice(16, 20),
        metaHex.slice(20, 32)
      ].join('-');
      return { dek, notebooksRecordId, slotIndex };
    } finally {
      wipeBytes(rawDek);
    }
  }

  /**
   * Creates a multi-slot v2 header where Slot 0 is the primary vault and Slot 1 is
   * uniform random chaff until a Decoy Password is set—providing plausible deniability.
   */
  async function createVaultKeys(password) {
    const primary = await buildRealSlot(password, 0);
    const chaff = createChaffSlot();
    const now = new Date().toISOString();
    return {
      dek: primary.dek,
      notebooksRecordId: primary.notebooksRecordId,
      slotIndex: 0,
      header: {
        id: 'vault-header',
        version: 2,
        kdf: 'PBKDF2-HMAC-SHA256',
        iterations: PBKDF2_ITERATIONS,
        cipher: 'AES-256-GCM',
        paddingBlock: PAD_BLOCK_SIZE,
        slots: [primary.slot, chaff],
        biometric: null,
        createdAt: now,
        updatedAt: now
      }
    };
  }

  /**
   * Attempts to unlock against any slot in header.slots (or single-slot v2 header).
   * Always evaluates slots cleanly and returns { dek, slotIndex, notebooksRecordId }.
   */
  async function unlockVaultKeys(password, header) {
    if (!header || header.version !== 2) {
      throw new Error('Unsupported vault header version');
    }
    const iterations = Number.isInteger(header.iterations) && header.iterations >= 100000
      ? header.iterations
      : PBKDF2_ITERATIONS;

    if (Array.isArray(header.slots) && header.slots.length >= 2) {
      for (let idx = 0; idx < header.slots.length; idx++) {
        try {
          return await tryUnlockSlot(password, header.slots[idx], idx, iterations);
        } catch {
          // Slot did not match this password; continue checking next slot
        }
      }
      throw new Error('Invalid master password');
    }

    // Backward compatibility with early single-slot v2 headers
    const salt = base64ToBytes(header.salt);
    const wrapIv = base64ToBytes(header.wrapIv);
    const wrappedDek = base64ToBytes(header.wrappedDek);
    const kek = await deriveKEK(password, salt, iterations);
    const wrapAad = encoder.encode('your-note-v2:dek-wrap:v2');
    const rawDekBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: wrapIv, additionalData: wrapAad },
      kek,
      wrappedDek
    );
    const rawDek = new Uint8Array(rawDekBuf);
    try {
      const dek = await crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      return { dek, slotIndex: 0, notebooksRecordId: null };
    } finally {
      wipeBytes(rawDek);
    }
  }

  /**
   * Configures or updates the Decoy Vault (Slot 1) after verifying the Primary Password (Slot 0).
   */
  async function configureDecoySlot(primaryPassword, decoyPassword, header) {
    if (primaryPassword === decoyPassword) {
      throw new Error('Decoy password must differ from primary password');
    }
    const iterations = Number.isInteger(header.iterations) ? header.iterations : PBKDF2_ITERATIONS;
    let slots = Array.isArray(header.slots) ? [...header.slots] : null;
    if (!slots) {
      // Upgrade single-slot header to 2-slot header preserving Slot 0 raw DEK
      const salt = base64ToBytes(header.salt);
      const kek = await deriveKEK(primaryPassword, salt, iterations);
      const rawBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(header.wrapIv), additionalData: encoder.encode('your-note-v2:dek-wrap:v2') },
        kek,
        base64ToBytes(header.wrappedDek)
      );
      const raw0 = new Uint8Array(rawBuf);
      const slot0 = await buildRealSlot(primaryPassword, 0, raw0);
      wipeBytes(raw0);
      slots = [slot0.slot, createChaffSlot()];
    } else {
      await tryUnlockSlot(primaryPassword, slots[0], 0, iterations);
    }

    const decoyBuilt = await buildRealSlot(decoyPassword, 1);
    slots[1] = decoyBuilt.slot;

    const nextHeader = {
      id: 'vault-header',
      version: 2,
      kdf: 'PBKDF2-HMAC-SHA256',
      iterations: PBKDF2_ITERATIONS,
      cipher: 'AES-256-GCM',
      paddingBlock: PAD_BLOCK_SIZE,
      slots,
      biometric: header.biometric || null,
      createdAt: header.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return {
      header: nextHeader,
      decoyDek: decoyBuilt.dek,
      decoyNotebooksRecordId: decoyBuilt.notebooksRecordId
    };
  }

  /**
   * Rotates the password & DEK for the currently active slot while leaving the sibling slot intact!
   */
  async function rotateMasterPassword(currentPassword, newPassword, currentHeader, activeSlotIndex = 0) {
    const iterations = Number.isInteger(currentHeader.iterations) ? currentHeader.iterations : PBKDF2_ITERATIONS;
    let slots = Array.isArray(currentHeader.slots) ? [...currentHeader.slots] : null;

    if (slots) {
      await tryUnlockSlot(currentPassword, slots[activeSlotIndex], activeSlotIndex, iterations);
      // Ensure new password doesn't collide with sibling slot
      const siblingIdx = activeSlotIndex === 0 ? 1 : 0;
      let collides = false;
      try {
        await tryUnlockSlot(newPassword, slots[siblingIdx], siblingIdx, iterations);
        collides = true;
      } catch { /* Good: does not collide */ }
      if (collides) {
        throw new Error('Password collision');
      }
      const rebuilt = await buildRealSlot(newPassword, activeSlotIndex);
      slots[activeSlotIndex] = rebuilt.slot;
      return {
        dek: rebuilt.dek,
        notebooksRecordId: rebuilt.notebooksRecordId,
        header: {
          ...currentHeader,
          slots,
          // Invalidate biometric enrollment if Slot 0 DEK rotated
          biometric: activeSlotIndex === 0 ? null : currentHeader.biometric,
          updatedAt: new Date().toISOString()
        }
      };
    }

    await unlockVaultKeys(currentPassword, currentHeader);
    const created = await createVaultKeys(newPassword);
    created.header.createdAt = currentHeader.createdAt || created.header.createdAt;
    return created;
  }

  /* ========================================================================
     WebAuthn Hardware / Biometric PRF Key Wrapping (Touch ID / Windows Hello / YubiKey)
     ======================================================================== */
  function isWebAuthnSupported() {
    return Boolean(window.PublicKeyCredential && navigator.credentials?.create && navigator.credentials?.get);
  }

  async function derivePrfWrappingKey(prfSecretBuffer, hkdfSalt) {
    const prfBytes = new Uint8Array(prfSecretBuffer);
    try {
      const baseKey = await crypto.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
      return await crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: hkdfSalt,
          info: encoder.encode('your-note-v2:webauthn-prf-kek')
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    } finally {
      wipeBytes(prfBytes);
    }
  }

  async function enrollBiometricUnlock(masterPassword, header) {
    if (!isWebAuthnSupported()) {
      throw new Error('WebAuthn not supported in this browser');
    }
    const iterations = Number.isInteger(header.iterations) ? header.iterations : PBKDF2_ITERATIONS;
    const slot0 = Array.isArray(header.slots) ? header.slots[0] : null;
    if (!slot0) throw new Error('Upgrade vault before enrolling passkey');

    // Unwrap Slot 0 rawDek temporarily to re-wrap under WebAuthn hardware PRF secret
    const kek = await deriveKEK(masterPassword, base64ToBytes(slot0.salt), iterations);
    const rawDekBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(slot0.wrapIv),
        additionalData: encoder.encode('your-note-v2:slot-wrap:0')
      },
      kek,
      base64ToBytes(slot0.wrappedDek)
    );
    const rawDek = new Uint8Array(rawDekBuf);

    try {
      const prfSalt = randomBytes(32);
      const hkdfSalt = randomBytes(32);
      const userId = randomBytes(16);
      const challenge = randomBytes(32);

      const credential = await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: 'Your Note Local Vault' },
          user: {
            id: userId,
            name: 'local-vault-owner',
            displayName: 'Your Note Local Owner'
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },   // ES256
            { type: 'public-key', alg: -257 }  // RS256
          ],
          authenticatorSelection: {
            userVerification: 'required',
            residentKey: 'preferred'
          },
          timeout: 60000,
          extensions: {
            prf: { eval: { first: prfSalt } }
          }
        }
      });

      if (!credential) throw new Error('Passkey creation cancelled');

      const rawId = new Uint8Array(credential.rawId);
      let extResults = credential.getClientExtensionResults?.() || {};
      let prfOutput = extResults?.prf?.results?.first;

      // Some platform authenticators (e.g. macOS Touch ID) only report prf.enabled=true on create()
      // and yield the deterministic secret on get(). Perform immediate verification get() if needed.
      if (!prfOutput) {
        if (extResults?.prf?.enabled === false) {
          throw new Error('PRF_UNSUPPORTED');
        }
        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge: randomBytes(32),
            allowCredentials: [{ type: 'public-key', id: rawId }],
            userVerification: 'required',
            timeout: 60000,
            extensions: {
              prf: { eval: { first: prfSalt } }
            }
          }
        });
        const getExt = assertion?.getClientExtensionResults?.() || {};
        prfOutput = getExt?.prf?.results?.first;
      }

      if (!prfOutput) {
        throw new Error('PRF_UNSUPPORTED');
      }

      const prfKek = await derivePrfWrappingKey(prfOutput, hkdfSalt);
      const wrapIv = randomBytes(IV_BYTES);
      const wrappedBuf = await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: wrapIv,
          additionalData: encoder.encode('your-note-v2:webauthn-prf-wrap:v1')
        },
        prfKek,
        rawDek
      );

      return {
        ...header,
        biometric: {
          version: 1,
          credentialId: bytesToBase64(rawId),
          prfSalt: bytesToBase64(prfSalt),
          hkdfSalt: bytesToBase64(hkdfSalt),
          wrapIv: bytesToBase64(wrapIv),
          wrappedDek: bytesToBase64(new Uint8Array(wrappedBuf)),
          enrolledAt: new Date().toISOString()
        },
        updatedAt: new Date().toISOString()
      };
    } finally {
      wipeBytes(rawDek);
    }
  }

  async function unlockWithBiometric(header) {
    if (!header?.biometric?.credentialId) {
      throw new Error('Biometric unlock is not configured');
    }
    const bio = header.biometric;
    const credId = base64ToBytes(bio.credentialId);
    const prfSalt = base64ToBytes(bio.prfSalt);
    const hkdfSalt = base64ToBytes(bio.hkdfSalt);

    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: credId }],
        userVerification: 'required',
        timeout: 60000,
        extensions: {
          prf: { eval: { first: prfSalt } }
        }
      }
    });

    const prfOutput = assertion?.getClientExtensionResults?.()?.prf?.results?.first;
    if (!prfOutput) {
      throw new Error('Authenticator did not return hardware encryption secret');
    }

    const prfKek = await derivePrfWrappingKey(prfOutput, hkdfSalt);
    const rawDekBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(bio.wrapIv),
        additionalData: encoder.encode('your-note-v2:webauthn-prf-wrap:v1')
      },
      prfKek,
      base64ToBytes(bio.wrappedDek)
    );
    const rawDek = new Uint8Array(rawDekBuf);
    try {
      const dek = await crypto.subtle.importKey(
        'raw',
        rawDek,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      const idSeed = new Uint8Array(rawDek.length + 7);
      idSeed.set(rawDek, 0);
      idSeed.set(encoder.encode(':nbmeta'), rawDek.length);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', idSeed));
      wipeBytes(idSeed);
      const metaHex = Array.from(digest.subarray(0, 16))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const notebooksRecordId = [
        metaHex.slice(0, 8),
        metaHex.slice(8, 12),
        metaHex.slice(12, 16),
        metaHex.slice(16, 20),
        metaHex.slice(20, 32)
      ].join('-');
      return { dek, slotIndex: 0, notebooksRecordId };
    } finally {
      wipeBytes(rawDek);
    }
  }

  /* ========================================================================
     JSON & Binary (Images / Voice Notes) Padded AEAD Encryption
     ======================================================================== */
  async function encryptBytes(rawBytes, dek, aadContext) {
    const iv = randomBytes(IV_BYTES);
    const padded = padBytes(rawBytes);
    const aad = encoder.encode(`your-note-v2:${aadContext}`);
    try {
      const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        dek,
        padded
      );
      return {
        iv: bytesToBase64(iv),
        ciphertext: bytesToBase64(new Uint8Array(encrypted)),
        paddedBytes: padded.length
      };
    } finally {
      wipeBytes(padded);
    }
  }

  async function decryptBytes(record, dek, aadContext) {
    const iv = base64ToBytes(record.iv);
    const ciphertext = base64ToBytes(record.ciphertext);
    const aad = encoder.encode(`your-note-v2:${aadContext}`);
    const clearBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      dek,
      ciphertext
    );
    const padded = new Uint8Array(clearBuf);
    const unpaddedView = unpadBytes(padded);
    const copy = new Uint8Array(unpaddedView.length);
    copy.set(unpaddedView);
    wipeBytes(padded);
    return copy;
  }

  async function encryptPayload(data, dek, aadContext) {
    const jsonBytes = encoder.encode(JSON.stringify(data));
    try {
      return await encryptBytes(jsonBytes, dek, aadContext);
    } finally {
      wipeBytes(jsonBytes);
    }
  }

  async function decryptPayload(record, dek, aadContext) {
    const bytes = await decryptBytes(record, dek, aadContext);
    try {
      return JSON.parse(decoder.decode(bytes));
    } finally {
      wipeBytes(bytes);
    }
  }

  async function decryptLegacyV1(v1Record, password) {
    const salt = base64ToBytes(v1Record.salt);
    const iterations = Number.isInteger(v1Record.iterations) && v1Record.iterations >= 100000
      ? v1Record.iterations
      : 600000;
    const kek = await deriveKEK(password, salt, iterations);
    const clearBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(v1Record.iv),
        additionalData: V1_AAD
      },
      kek,
      base64ToBytes(v1Record.ciphertext)
    );
    const parsed = JSON.parse(decoder.decode(clearBuf));
    if (parsed?.schema !== 1 || !Array.isArray(parsed.notes)) {
      throw new Error('Invalid legacy v1 vault');
    }
    return parsed.notes;
  }

  function evaluatePasswordStrength(password) {
    if (!password) {
      return { bits: 0, score: 0, tier: 'empty' };
    }
    const chars = Array.from(password);
    const length = chars.length;
    let pool = 0;
    if (/[a-z]/.test(password)) pool += 26;
    if (/[A-Z]/.test(password)) pool += 26;
    if (/[0-9]/.test(password)) pool += 10;
    if (/[^a-zA-Z0-9\s]/.test(password)) pool += 33;
    if (/\s/.test(password)) pool += 1;
    if (/[^\x00-\x7F]/.test(password)) pool += 64;

    const uniqueCount = new Set(chars).size;
    const repetitionFactor = Math.max(0.45, uniqueCount / length);
    let bits = Math.round(length * Math.log2(Math.max(pool, 2)) * repetitionFactor);

    if (/^(.)\1+$/.test(password) || /(0123|1234|2345|3456|4567|5678|6789|abcd|qwerty|password)/i.test(password)) {
      bits = Math.max(12, Math.round(bits * 0.55));
    }

    let score = 1;
    let tier = 'weak';
    if (length < 10 || bits < 45) {
      score = 1;
      tier = 'weak';
    } else if (bits < 65) {
      score = 2;
      tier = 'fair';
    } else if (bits < 85) {
      score = 3;
      tier = 'strong';
    } else {
      score = 4;
      tier = 'fortress';
    }
    return { bits, score, tier };
  }

  function generatePassphrase() {
    const words = [
      'amber', 'anchor', 'aurora', 'bamboo', 'banyan', 'breeze', 'canvas', 'cedar',
      'cipher', 'cloud', 'cobalt', 'coral', 'cosmos', 'crystal', 'dawn', 'delta',
      'ember', 'falcon', 'fern', 'fjord', 'forest', 'galaxy', 'granite', 'harbor',
      'horizon', 'indigo', 'island', 'ivory', 'jasper', 'lagoon', 'lantern', 'lotus',
      'marble', 'meadow', 'meteor', 'mist', 'monsoon', 'nebula', 'obsidian', 'ocean',
      'olive', 'onyx', 'opal', 'orbit', 'orchid', 'paper', 'pebble', 'pine',
      'prism', 'quartz', 'quiet', 'rain', 'river', 'saffron', 'sage', 'shadow',
      'silver', 'solstice', 'spark', 'spruce', 'summit', 'timber', 'topaz', 'valley',
      'velvet', 'violet', 'willow', 'zenith'
    ];
    const rand = new Uint32Array(6);
    crypto.getRandomValues(rand);
    const picked = [];
    for (let i = 0; i < 5; i++) {
      picked.push(words[rand[i] % words.length]);
    }
    const num = (rand[5] % 900) + 100;
    return `${picked.join('-')}-${num}`;
  }

  return Object.freeze({
    PBKDF2_ITERATIONS,
    PAD_BLOCK_SIZE,
    bytesToBase64,
    base64ToBytes,
    createVaultKeys,
    unlockVaultKeys,
    configureDecoySlot,
    rotateMasterPassword,
    isWebAuthnSupported,
    enrollBiometricUnlock,
    unlockWithBiometric,
    encryptBytes,
    decryptBytes,
    encryptPayload,
    decryptPayload,
    decryptLegacyV1,
    evaluatePasswordStrength,
    generatePassphrase
  });
})();

# Security Architecture & Threat Model

**Author:** Simanto

## Cryptographic Specification

| Layer | Mechanism | Details |
| :--- | :--- | :--- |
| **Key Derivation (KDF)** | `PBKDF2-HMAC-SHA256` | `600,000` iterations, 256-bit CSPRNG salt per slot |
| **Key Hierarchy** | Multi-Slot Envelope (`KEK` → `DEK`) | Two uniform slots per header; non-extractable Web Crypto `CryptoKey` |
| **Plausible Deniability** | Indistinguishable Dual Key Slots | Unused Slot 1 holds CSPRNG chaff of identical byte lengths (`32B` salt, `12B` IV, `48B` ciphertext) |
| **Hardware Unlock** | `WebAuthn PRF` + `HKDF-SHA256` | Wraps Slot 0 DEK with authenticator-derived secret (Touch ID / Windows Hello / FIDO2) |
| **Authenticated Cipher** | `AES-256-GCM` (AEAD) | 96-bit fresh random IV per write, 128-bit authentication tag |
| **Context Binding** | Additional Authenticated Data (`AAD`) | Scoped per record (`your-note-v2:note:<uuid>`, `your-note-v2:att:<noteId>:<attId>`) |
| **Metadata Defense** | `1,024-byte` Block Padding + EXIF Strip | 4-byte length prefix + random tail padding; attached images re-encoded via Canvas to strip EXIF/GPS |
| **XSS Defense** | Strict CSP + DOM-only rendering | Zero `innerHTML` usage across the entire codebase; zero external scripts or fonts |

---

## Threat Boundaries

1. **Zero Network Attack Surface**: All cryptographic operations and storage occur strictly inside the local browser or Tauri WebView. No password, key, or note content is ever transmitted.
2. **Coercion & Plausible Deniability**: Unlocking with a configured Decoy Password decrypts only Slot 1 records, hides Decoy/Biometric management panels in the UI, and restricts backup exports during that session to Slot 1 records only.
3. **Endpoint Integrity**: As with all local encryption software, security while unlocked relies on the host operating system being free of kernel/OS keyloggers, screen-capture malware, or untrusted browser extensions with host access.
4. **Zero-Knowledge Recovery**: Lost master passwords cannot be reset or recovered. Maintain secure offline copies of your master password and `.ynvault.json` backups.

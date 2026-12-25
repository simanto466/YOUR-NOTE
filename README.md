# Your Note — Encrypted Private Notebook & Sketch Studio

> **A quieter, fortress-grade place to think.**  
> **ভাবনার জন্য একটি শান্ত ও দুর্ভেদ্য ব্যক্তিগত জায়গা।**

**Your Note** is an open-source, zero-dependency, local-first encrypted notebook, media, and freehand sketch studio created by **Simanto**. It combines a calm, tactile paper interface with multi-slot zero-knowledge encryption.

Everything runs **100% locally on your device** (Windows, macOS, Linux, iPadOS, Android). No accounts, no servers, no telemetry, and zero third-party network requests.

---
## 🖥️ Application Preview

![YourNote Application Interface](./assets/your-note-dashboard.png)
## Highlights

- **Multi-Slot Envelope Encryption (`AES-256-GCM` + `PBKDF2-SHA256` 600,000 iterations)**:
  - Master password derives a non-extractable Key Encryption Key (`KEK`) wrapping a random 256-bit Data Encryption Key (`DEK`).
  - Every record is padded to `1,024-byte` blocks with random noise and bound to record-specific Additional Authenticated Data (`AAD`).
  - Rotate your Master Password and re-key the vault at any time from the Security Center.
- **Plausible Deniability — Decoy / Duress Vault**:
  - Two uniform cryptographic key slots exist in every vault header from day one (unused slots hold indistinguishable random chaff).
  - Configure a separate **Decoy Password** that unlocks an isolated, innocent-looking workspace while leaving primary notes cryptographically undetectable.
- **Biometric & Hardware Security Key Unlock (`WebAuthn PRF`)**:
  - Unlock locally using **Touch ID, Windows Hello, or YubiKey** via hardware PRF key wrapping—your encryption key is never stored in cleartext.
- **Encrypted Image & Voice Memo Attachments (EXIF-Stripped)**:
  - Paste, drag-and-drop, or select images—automatically re-encoded locally to strip GPS/camera EXIF metadata before `AES-256-GCM` encryption.
  - Built-in encrypted voice memo recorder directly on each page.
- **Time-Machine Version History**:
  - Automatic and manual encrypted snapshots per page with side-by-side preview and non-destructive restore.
- **Tactile Paper & Multilingual Studio**:
  - **4 Paper Templates**: Ruled Paper, Blank Paper, Dot Grid, Squared Graph.
  - **3 Reading Themes**: Paper Light, Warm Sepia, Midnight Ink.
  - **Freehand Vector Ink Sketchpad**: Smooth quadratic Bezier pen, highlighter, and eraser strokes stored encrypted inside the note.
  - **Any-Language Writing**: Full English and বাংলা UI, automatic bidirectional (`dir="auto"`) script alignment, IME-safe shortcuts, and `Intl.Segmenter` word/character counting.

---

## Effortless Installation & Running on Any Computer

### 1. Instant Web / Desktop PWA (No Build Required)
- **Live App (GitHub Pages)**: **[https://simanto466.github.io/YOUR-NOTE/](https://simanto466.github.io/YOUR-NOTE/)** — open in Safari, Chrome, Brave, or Edge and click **Install App** (or Safari **File → Add to Dock…**) to install it like a native offline app on macOS, Windows, Linux, iPad, or Android.
- **Clone & Double-Click Local Run**:
  ```bash
  git clone https://github.com/simanto466/YOUR-NOTE.git
  cd YOUR-NOTE
  ```
  - **macOS / Linux**: Double-click `start-mac-linux.command` (or run `python3 -m http.server 8080` and open `http://localhost:8080`).
  - **Windows**: Double-click `start-windows.bat`.

### 2. Native Desktop Installers (`.dmg`, `.exe`, `.msi`, `.AppImage`, `.deb`) via Tauri
- **Automated via GitHub Releases**: Push any tag matching `v*` (e.g. `git tag v2.1.0 && git push origin v2.1.0`), and `.github/workflows/release-desktop.yml` automatically compiles native installers for Windows, macOS (Apple Silicon & Intel), and Linux.
- **Build Locally** *(requires Node.js 20+ and Rust)*:
  ```bash
  npm install
  npx tauri icon assets/icon.svg
  npm run desktop:build
  ```

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl/Cmd + Shift + L` | **Instant Panic Lock** (wipes memory across all open tabs) |
| `Ctrl/Cmd + K` | Global instant search |
| `N` *(outside inputs)* | Open a fresh encrypted page |
| `Ctrl/Cmd + B` / `I` | Bold / Italic formatting |
| `Escape` | Exit Focus Mode or return to Library on mobile |

---

## Security Specification

See [SECURITY.md](./SECURITY.md) for cryptographic architecture and threat boundaries.

## Author & License

Created by **Simanto**. Released under the [MIT License](./LICENSE).

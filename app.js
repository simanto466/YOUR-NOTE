'use strict';

/**
 * Your Note — Studio & Multi-Slot Encrypted Vault Controller
 * Author: Simanto
 * License: MIT
 */

(() => {
  const DB_NAME = 'your-note-private-v2';
  const DB_VERSION = 2;
  const META_STORE = 'meta';
  const NOTES_STORE = 'notes';
  const ATTACHMENTS_STORE = 'attachments';

  const LEGACY_DB_NAME = 'your-note-private';
  const LEGACY_STORE = 'vault';
  const LEGACY_ID = 'primary';

  const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
  const MAX_SNAPSHOTS_PER_NOTE = 15;
  const HIGHLIGHT_COLOR = 'rgba(250, 208, 72, 0.45)';

  const I18N = window.YN_I18N;
  const CRYPTO = window.YN_CRYPTO;
  const EDITOR = window.YN_EDITOR;
  const SKETCH = window.YN_SKETCH;

  const $ = (id) => document.getElementById(id);

  const ACCENT_COLORS = ['ivory', 'sage', 'ocean', 'lavender', 'rose', 'amber'];
  const PAPER_STYLES = ['ruled', 'blank', 'dotted', 'grid'];
  const FONTS = ['sans', 'serif', 'mono'];
  const THEMES = ['light', 'sepia', 'dark'];

  const DEFAULT_NOTEBOOKS = [
    { id: 'general', nameKey: 'allNotebooks', color: 'ivory', system: true },
    { id: 'personal', nameKey: 'nbPersonal', color: 'ocean', system: true },
    { id: 'work', nameKey: 'nbWork', color: 'sage', system: true },
    { id: 'journal', nameKey: 'nbJournal', color: 'amber', system: true },
    { id: 'ideas', nameKey: 'nbIdeas', color: 'lavender', system: true }
  ];

  const wordSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null;
  const charSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

  const syncChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('your-note-vault-sync')
    : null;

  const state = {
    language: (() => {
      try {
        const stored = localStorage.getItem('yn:language');
        if (stored && I18N[stored]) return stored;
      } catch { /* Storage unavailable */ }
      return navigator.language?.toLowerCase().startsWith('bn') ? 'bn' : 'en';
    })(),
    theme: (() => {
      try {
        const stored = localStorage.getItem('yn:theme');
        if (THEMES.includes(stored)) return stored;
      } catch { /* Storage unavailable */ }
      return 'light';
    })(),
    viewLayout: (() => {
      try {
        return localStorage.getItem('yn:layout') === 'list' ? 'list' : 'grid';
      } catch { return 'grid'; }
    })(),
    security: (() => {
      try {
        const parsed = JSON.parse(localStorage.getItem('yn:security:v2') || '{}');
        return {
          autoLockMinutes: [1, 5, 15, 30].includes(Number(parsed.autoLockMinutes)) ? Number(parsed.autoLockMinutes) : 5,
          lockOnHide: Boolean(parsed.lockOnHide),
          blurOnUnfocus: Boolean(parsed.blurOnUnfocus)
        };
      } catch {
        return { autoLockMinutes: 5, lockOnHide: false, blurOnUnfocus: false };
      }
    })(),
    db: null,
    header: null,
    legacyRecord: null,
    dek: null,
    activeSlot: 0,
    notebooksRecordId: null,
    notebooks: structuredCloneDefaultNotebooks(),
    notes: [],
    selectedId: null,
    filter: 'all',
    activeNotebook: null,
    activeTag: null,
    search: '',
    sort: 'updated',
    focusMode: false,
    sketchOpen: false,
    sketchPad: null,
    newNotebookColor: 'ocean',
    pendingFormats: {
      bold: null,
      italic: null,
      underline: null,
      strike: null,
      highlight: null
    },
    activeBlobUrls: [],
    mediaRecorder: null,
    mediaStream: null,
    recordedChunks: [],
    selectedSnapshotId: null,
    dirtyNoteIds: new Set(),
    notebooksDirty: false,
    saveTimer: null,
    saveQueue: Promise.resolve(),
    autoLockTimer: null,
    toastTimer: null,
    pendingBackup: null,
    installPrompt: null,
    failedAttempts: 0,
    lockoutUntil: 0
  };

  function structuredCloneDefaultNotebooks() {
    return DEFAULT_NOTEBOOKS.map((nb) => ({ ...nb }));
  }

  function resetPendingFormats() {
    state.pendingFormats.bold = null;
    state.pendingFormats.italic = null;
    state.pendingFormats.underline = null;
    state.pendingFormats.strike = null;
    state.pendingFormats.highlight = null;
  }

  function t(key, values = {}) {
    let value = I18N[state.language]?.[key] ?? I18N.en[key] ?? key;
    for (const [name, replacement] of Object.entries(values)) {
      value = value.replaceAll(`{${name}}`, String(replacement));
    }
    return value;
  }

  /* ========================================================================
     IndexedDB Storage Layer
     ======================================================================== */
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(NOTES_STORE)) {
          db.createObjectStore(NOTES_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(ATTACHMENTS_STORE)) {
          db.createObjectStore(ATTACHMENTS_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB unavailable'));
    });
  }

  function checkLegacyDatabase() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(LEGACY_DB_NAME, 1);
        req.onupgradeneeded = () => {
          req.transaction.abort();
        };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(LEGACY_STORE)) {
            db.close();
            resolve(null);
            return;
          }
          const tx = db.transaction(LEGACY_STORE, 'readonly');
          const getReq = tx.objectStore(LEGACY_STORE).get(LEGACY_ID);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result || null);
          };
          getReq.onerror = () => {
            db.close();
            resolve(null);
          };
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function dbGet(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  function dbGetAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function dbWriteBatch({
    metaRecords = [],
    noteRecords = [],
    deleteNoteIds = [],
    attachmentRecords = [],
    deleteAttachmentIds = []
  }) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction([META_STORE, NOTES_STORE, ATTACHMENTS_STORE], 'readwrite');
      const metaStore = tx.objectStore(META_STORE);
      const notesStore = tx.objectStore(NOTES_STORE);
      const attStore = tx.objectStore(ATTACHMENTS_STORE);

      for (const item of metaRecords) metaStore.put(item);
      for (const item of noteRecords) notesStore.put(item);
      for (const id of deleteNoteIds) notesStore.delete(id);
      for (const att of attachmentRecords) attStore.put(att);
      for (const id of deleteAttachmentIds) attStore.delete(id);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Vault write failed'));
      tx.onabort = () => reject(tx.error || new Error('Vault transaction aborted'));
    });
  }

  function dbReplaceEntireVault({ header, encryptedNotebooksMeta = null, encryptedNotes = [], encryptedAttachments = [] }) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction([META_STORE, NOTES_STORE, ATTACHMENTS_STORE], 'readwrite');
      const metaStore = tx.objectStore(META_STORE);
      const notesStore = tx.objectStore(NOTES_STORE);
      const attStore = tx.objectStore(ATTACHMENTS_STORE);

      metaStore.clear();
      notesStore.clear();
      attStore.clear();

      metaStore.put(header);
      if (encryptedNotebooksMeta) metaStore.put(encryptedNotebooksMeta);
      for (const rec of encryptedNotes) notesStore.put(rec);
      for (const att of encryptedAttachments) attStore.put(att);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Vault replacement failed'));
      tx.onabort = () => reject(tx.error || new Error('Vault replacement aborted'));
    });
  }

  function dbClearAll() {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction([META_STORE, NOTES_STORE, ATTACHMENTS_STORE], 'readwrite');
      tx.objectStore(META_STORE).clear();
      tx.objectStore(NOTES_STORE).clear();
      tx.objectStore(ATTACHMENTS_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ========================================================================
     Note, Rich-Tree, Attachment & Snapshot Normalization
     ======================================================================== */
  function normalizeNote(raw) {
    const now = Date.now();
    return {
      id: typeof raw?.id === 'string' && raw.id.length <= 64 ? raw.id : crypto.randomUUID(),
      title: typeof raw?.title === 'string' ? raw.title.slice(0, 160) : '',
      body: typeof raw?.body === 'string' ? raw.body : '',
      richTree: Array.isArray(raw?.richTree) ? raw.richTree : null,
      tags: Array.isArray(raw?.tags)
        ? [...new Set(raw.tags.filter((x) => typeof x === 'string').map((x) => x.trim().replace(/^#/, '').slice(0, 32)).filter(Boolean))].slice(0, 15)
        : [],
      notebookId: typeof raw?.notebookId === 'string' && raw.notebookId ? raw.notebookId : 'general',
      paperStyle: PAPER_STYLES.includes(raw?.paperStyle) ? raw.paperStyle : 'ruled',
      accentColor: ACCENT_COLORS.includes(raw?.accentColor) ? raw.accentColor : 'ivory',
      fontFamily: FONTS.includes(raw?.fontFamily) ? raw.fontFamily : 'sans',
      strokes: Array.isArray(raw?.strokes) ? raw.strokes : [],
      attachments: Array.isArray(raw?.attachments)
        ? raw.attachments
            .filter((a) => a && typeof a.id === 'string' && ['image', 'audio'].includes(a.type))
            .map((a) => ({
              id: a.id.slice(0, 64),
              type: a.type,
              name: typeof a.name === 'string' ? a.name.slice(0, 80) : a.type,
              mime: typeof a.mime === 'string' ? a.mime.slice(0, 48) : (a.type === 'image' ? 'image/webp' : 'audio/webm'),
              size: Number.isFinite(a.size) ? a.size : 0,
              createdAt: Number.isFinite(a.createdAt) ? a.createdAt : now
            }))
        : [],
      history: Array.isArray(raw?.history)
        ? raw.history
            .filter((h) => h && typeof h.id === 'string' && Number.isFinite(h.timestamp))
            .slice(0, MAX_SNAPSHOTS_PER_NOTE)
            .map((h) => ({
              id: h.id.slice(0, 64),
              timestamp: h.timestamp,
              title: typeof h.title === 'string' ? h.title.slice(0, 160) : '',
              body: typeof h.body === 'string' ? h.body : '',
              richTree: Array.isArray(h.richTree) ? h.richTree : null,
              wordCount: Number.isFinite(h.wordCount) ? h.wordCount : 0
            }))
        : [],
      pinned: Boolean(raw?.pinned),
      favorite: Boolean(raw?.favorite),
      trashed: Boolean(raw?.trashed),
      trashedAt: Number.isFinite(raw?.trashedAt) ? raw.trashedAt : null,
      createdAt: Number.isFinite(raw?.createdAt) ? raw.createdAt : now,
      updatedAt: Number.isFinite(raw?.updatedAt) ? raw.updatedAt : now
    };
  }

  function normalizeNotebooks(list) {
    const custom = Array.isArray(list)
      ? list
          .filter((nb) => nb && typeof nb.id === 'string' && !nb.system && typeof nb.name === 'string' && nb.name.trim())
          .map((nb) => ({
            id: nb.id.slice(0, 48),
            name: nb.name.trim().slice(0, 42),
            color: ACCENT_COLORS.includes(nb.color) ? nb.color : 'ocean',
            system: false
          }))
      : [];
    return [...structuredCloneDefaultNotebooks(), ...custom];
  }

  function notebookDisplayName(nb) {
    return nb.system ? t(nb.nameKey) : nb.name;
  }

  /* ========================================================================
     Multilingual Word & Grapheme Counting
     ======================================================================== */
  function countWords(text) {
    const trimmed = (text || '').trim();
    if (!trimmed) return 0;
    if (wordSegmenter) {
      let count = 0;
      for (const seg of wordSegmenter.segment(trimmed)) {
        if (seg.isWordLike) count++;
      }
      return count;
    }
    return trimmed.split(/[\s\u200b]+/u).filter(Boolean).length;
  }

  function countChars(text) {
    if (!text) return 0;
    const clean = text.replace(/\u200B/g, '');
    if (charSegmenter) {
      let count = 0;
      for (const _ of charSegmenter.segment(clean)) count++;
      return count;
    }
    return Array.from(clean).length;
  }

  function dateLabel(timestamp, includeTime = false) {
    try {
      const opts = includeTime
        ? { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { month: 'short', day: 'numeric', year: 'numeric' };
      return new Intl.DateTimeFormat(state.language === 'bn' ? 'bn-BD' : undefined, opts).format(new Date(timestamp));
    } catch {
      return new Date(timestamp).toLocaleString();
    }
  }

  /* ========================================================================
     Theme, Language & UI Feedback
     ======================================================================== */
  function setTheme(theme) {
    const next = THEMES.includes(theme) ? theme : 'light';
    state.theme = next;
    document.body.dataset.theme = next;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.content = next === 'dark' ? '#101318' : next === 'sepia' ? '#e6dcc8' : '#f2eee4';
    }
    $('themeGlyph').textContent = next === 'dark' ? '☾' : next === 'sepia' ? '☕' : '☀';
    const labelKey = next === 'dark' ? 'themeDark' : next === 'sepia' ? 'themeSepia' : 'themeLight';
    $('themeLabel').dataset.i18n = labelKey;
    $('themeLabel').textContent = t(labelKey);
    try { localStorage.setItem('yn:theme', next); } catch { /* Session-only */ }
    if (state.sketchPad) state.sketchPad.redraw();
  }

  function cycleTheme() {
    const idx = THEMES.indexOf(state.theme);
    setTheme(THEMES[(idx + 1) % THEMES.length]);
  }

  function setLanguage(language) {
    state.language = I18N[language] ? language : 'en';
    try { localStorage.setItem('yn:language', state.language); } catch { /* Session-only */ }
    document.documentElement.lang = state.language;

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (!key) return;
      const val = t(key);
      if ('placeholder' in el) el.placeholder = val;
      el.dataset.placeholder = val;
    });
    $('languageButton').textContent = state.language === 'bn' ? 'English' : 'বাংলা';
    const isVisiblePass = $('passwordInput').type === 'text';
    $('togglePasswordBtn').textContent = isVisiblePass ? t('hidePassword') : t('showPassword');
    updateAuthScreenCopy();
    updateEntropyMeter($('passwordInput').value);
    if (state.dek) renderAll();
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 2900);
  }

  function setSaveStatus(status) {
    const wrap = $('saveStatusWrap');
    wrap.classList.toggle('saving', status === 'saving');
    wrap.classList.toggle('error', status === 'error');
    $('saveStatus').textContent =
      status === 'saving' ? t('saving') : status === 'error' ? t('saveError') : t('savedLocally');
  }

  function revokeActiveBlobs() {
    for (const url of state.activeBlobUrls) {
      try { URL.revokeObjectURL(url); } catch { /* Ignore */ }
    }
    state.activeBlobUrls = [];
  }

  function stopOngoingAudioRecording() {
    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      try { state.mediaRecorder.stop(); } catch { /* Ignore */ }
    }
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((tr) => tr.stop());
      state.mediaStream = null;
    }
    state.mediaRecorder = null;
    state.recordedChunks = [];
    $('recordAudioBtn').classList.remove('record-active');
    $('recordAudioGlyph').textContent = '🎙';
    $('recordAudioLabel').textContent = t('recordVoice');
  }

  /* ========================================================================
     Authentication, Multi-Slot Decoy Isolation & WebAuthn Biometric Unlock
     ======================================================================== */
  function hasExistingVault() {
    return Boolean(state.header || state.legacyRecord);
  }

  function updateAuthScreenCopy() {
    const exists = hasExistingVault();
    $('authTitle').textContent = exists ? t('welcome') : t('createPasswordTitle');
    $('authDescription').textContent = exists ? t('unlockDescription') : t('createPasswordDescription');
    $('confirmPasswordGroup').hidden = exists;
    $('entropyMeterWrap').hidden = exists;
    $('generatePassphraseBtn').hidden = exists;
    $('passwordInput').autocomplete = exists ? 'current-password' : 'new-password';
    $('authSubmitLabel').textContent = exists ? t('unlock') : t('createVault');
    $('biometricUnlockBtn').hidden = !(exists && state.header?.biometric?.credentialId && CRYPTO.isWebAuthnSupported());
  }

  function updateEntropyMeter(password) {
    if (hasExistingVault()) return;
    const { bits, tier } = CRYPTO.evaluatePasswordStrength(password);
    const bar = $('entropyBar');
    const widths = { empty: '4%', weak: '25%', fair: '52%', strong: '78%', fortress: '100%' };
    bar.style.width = widths[tier] || '10%';
    bar.dataset.tier = tier;
    const labelMap = {
      empty: 'entropyWeak',
      weak: 'entropyWeak',
      fair: 'entropyFair',
      strong: 'entropyStrong',
      fortress: 'entropyFortress'
    };
    $('entropyLabel').textContent = t(labelMap[tier] || 'entropyWeak');
    $('entropyBits').textContent = t('bitsLabel', { n: bits });
  }

  function showApp() {
    $('authScreen').hidden = true;
    $('workspace').hidden = false;
    $('lockButton').hidden = false;
    $('privacyShield').hidden = true;
    renderAll();
    startAutoLock();
  }

  function showAuth() {
    $('workspace').hidden = true;
    $('lockButton').hidden = true;
    $('privacyShield').hidden = true;
    $('authScreen').hidden = false;
    ['restoreDialog', 'notebookDialog', 'securityDialog', 'historyDialog', 'imageLightboxDialog'].forEach((id) => {
      const dlg = $(id);
      if (dlg?.open) dlg.close();
    });
    $('passwordInput').type = 'password';
    $('passwordInput').value = '';
    $('confirmPasswordInput').value = '';
    $('togglePasswordBtn').textContent = t('showPassword');
    $('authMessage').textContent = '';
    updateAuthScreenCopy();
    updateEntropyMeter('');
    $('passwordInput').focus();
  }

  async function loadDecryptedVault(dek, notebooksRecordId) {
    let notebooks = structuredCloneDefaultNotebooks();
    const allNoteRecords = await dbGetAll(NOTES_STORE);
    const decryptedNotes = [];

    for (const rec of allNoteRecords) {
      if (notebooksRecordId && rec.id === notebooksRecordId) {
        try {
          const nbData = await CRYPTO.decryptPayload(rec, dek, `notebooks:${notebooksRecordId}`);
          notebooks = normalizeNotebooks(nbData?.notebooks);
        } catch { /* Ignore */ }
        continue;
      }
      try {
        const noteObj = await CRYPTO.decryptPayload(rec, dek, `note:${rec.id}`);
        if (noteObj && typeof noteObj === 'object' && !noteObj.__isNotebookMeta) {
          decryptedNotes.push(normalizeNote(noteObj));
        }
      } catch {
        // Sibling vault slot record; preserve untouched
      }
    }

    if (notebooks.length === DEFAULT_NOTEBOOKS.length) {
      const legacyNbMeta = await dbGet(META_STORE, 'vault-notebooks');
      if (legacyNbMeta) {
        try {
          const nbData = await CRYPTO.decryptPayload(legacyNbMeta, dek, 'notebooks');
          notebooks = normalizeNotebooks(nbData?.notebooks);
        } catch { /* Ignore */ }
      }
    }

    return { notebooks, notes: decryptedNotes };
  }

  async function buildSlotNoteRecords(dek, notebooksRecordId, notes, notebooks) {
    const records = [];
    if (notebooksRecordId) {
      const customNotebooks = notebooks.filter((nb) => !nb.system);
      const encNb = await CRYPTO.encryptPayload(
        { __isNotebookMeta: true, notebooks: customNotebooks },
        dek,
        `notebooks:${notebooksRecordId}`
      );
      records.push({
        id: notebooksRecordId,
        iv: encNb.iv,
        ciphertext: encNb.ciphertext,
        updatedAt: Date.now()
      });
    }
    for (const note of notes) {
      const enc = await CRYPTO.encryptPayload(note, dek, `note:${note.id}`);
      records.push({
        id: note.id,
        iv: enc.iv,
        ciphertext: enc.ciphertext,
        updatedAt: note.updatedAt
      });
    }
    return records;
  }

  async function handleAuth(event) {
    event.preventDefault();
    const now = Date.now();
    if (now < state.lockoutUntil) {
      const remaining = Math.ceil((state.lockoutUntil - now) / 1000);
      $('authMessage').textContent = t('rateLimited', { s: remaining });
      return;
    }

    const password = $('passwordInput').value;
    $('authMessage').textContent = '';
    $('authSubmitButton').disabled = true;

    try {
      if (!hasExistingVault()) {
        if (Array.from(password).length < 10) throw new Error(t('passwordLength'));
        if (password !== $('confirmPasswordInput').value) throw new Error(t('passwordMismatch'));

        const { dek, header, slotIndex, notebooksRecordId } = await CRYPTO.createVaultKeys(password);
        const initialNotebooks = structuredCloneDefaultNotebooks();
        const slotRecords = await buildSlotNoteRecords(dek, notebooksRecordId, [], initialNotebooks);
        await dbReplaceEntireVault({ header, encryptedNotes: slotRecords });

        state.header = header;
        state.dek = dek;
        state.activeSlot = slotIndex;
        state.notebooksRecordId = notebooksRecordId;
        state.notebooks = initialNotebooks;
        state.notes = [];
        state.failedAttempts = 0;
      } else if (state.header) {
        const { dek, slotIndex, notebooksRecordId } = await CRYPTO.unlockVaultKeys(password, state.header);
        const { notebooks, notes } = await loadDecryptedVault(dek, notebooksRecordId);
        state.dek = dek;
        state.activeSlot = slotIndex;
        state.notebooksRecordId = notebooksRecordId;
        state.notebooks = notebooks;
        state.notes = notes;
        state.failedAttempts = 0;
      } else if (state.legacyRecord) {
        const legacyNotes = (await CRYPTO.decryptLegacyV1(state.legacyRecord, password)).map(normalizeNote);
        const { dek, header, slotIndex, notebooksRecordId } = await CRYPTO.createVaultKeys(password);
        const notebooks = structuredCloneDefaultNotebooks();
        const slotRecords = await buildSlotNoteRecords(dek, notebooksRecordId, legacyNotes, notebooks);
        await dbReplaceEntireVault({ header, encryptedNotes: slotRecords });

        state.header = header;
        state.legacyRecord = null;
        state.dek = dek;
        state.activeSlot = slotIndex;
        state.notebooksRecordId = notebooksRecordId;
        state.notebooks = notebooks;
        state.notes = legacyNotes;
        state.failedAttempts = 0;
      }

      $('passwordInput').value = '';
      $('confirmPasswordInput').value = '';
      showApp();
    } catch (error) {
      if (error.message === t('passwordLength') || error.message === t('passwordMismatch')) {
        $('authMessage').textContent = error.message;
      } else if (hasExistingVault()) {
        state.failedAttempts++;
        if (state.failedAttempts >= 3) {
          const delaySec = Math.min(30, 3 * Math.pow(2, state.failedAttempts - 3));
          state.lockoutUntil = Date.now() + delaySec * 1000;
          $('authMessage').textContent = t('rateLimited', { s: delaySec });
        } else {
          $('authMessage').textContent = t('wrongPassword');
        }
      } else {
        $('authMessage').textContent = t('somethingWrong');
      }
    } finally {
      $('authSubmitButton').disabled = false;
    }
  }

  async function handleBiometricUnlock() {
    if (!state.header?.biometric) return;
    $('authMessage').textContent = '';
    $('biometricUnlockBtn').disabled = true;
    try {
      const { dek, slotIndex, notebooksRecordId } = await CRYPTO.unlockWithBiometric(state.header);
      const { notebooks, notes } = await loadDecryptedVault(dek, notebooksRecordId);
      state.dek = dek;
      state.activeSlot = slotIndex;
      state.notebooksRecordId = notebooksRecordId;
      state.notebooks = notebooks;
      state.notes = notes;
      state.failedAttempts = 0;
      showApp();
    } catch {
      $('authMessage').textContent = t('biometricFailed');
    } finally {
      $('biometricUnlockBtn').disabled = false;
    }
  }

  /* ========================================================================
     Incremental Persistence & Session Lock Hygiene
     ======================================================================== */
  function markNoteDirty(noteId) {
    state.dirtyNoteIds.add(noteId);
    scheduleSave();
  }

  function markNotebooksDirty() {
    state.notebooksDirty = true;
    scheduleSave();
  }

  function scheduleSave() {
    setSaveStatus('saving');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      flushPendingSaves().catch(() => setSaveStatus('error'));
    }, 360);
  }

  async function flushPendingSaves(deleteIds = [], deleteAttachmentIds = []) {
    clearTimeout(state.saveTimer);
    if (!state.dek || !state.header) return;

    const dirtyIds = [...state.dirtyNoteIds];
    const saveNb = state.notebooksDirty;
    state.dirtyNoteIds.clear();
    state.notebooksDirty = false;

    if (!dirtyIds.length && !saveNb && !deleteIds.length && !deleteAttachmentIds.length) {
      setSaveStatus('saved');
      return state.saveQueue;
    }

    const dekSnapshot = state.dek;
    const nbRecordIdSnapshot = state.notebooksRecordId;
    const notesToEncrypt = dirtyIds
      .map((id) => state.notes.find((n) => n.id === id))
      .filter(Boolean)
      .map((n) => structuredCloneNote(n));
    const customNbSnapshot = saveNb
      ? state.notebooks.filter((nb) => !nb.system).map((nb) => ({ ...nb }))
      : null;

    state.saveQueue = state.saveQueue
      .catch(() => {})
      .then(async () => {
        const noteRecords = [];

        if (customNbSnapshot && nbRecordIdSnapshot) {
          const encNb = await CRYPTO.encryptPayload(
            { __isNotebookMeta: true, notebooks: customNbSnapshot },
            dekSnapshot,
            `notebooks:${nbRecordIdSnapshot}`
          );
          noteRecords.push({
            id: nbRecordIdSnapshot,
            iv: encNb.iv,
            ciphertext: encNb.ciphertext,
            updatedAt: Date.now()
          });
        }

        for (const note of notesToEncrypt) {
          const enc = await CRYPTO.encryptPayload(note, dekSnapshot, `note:${note.id}`);
          noteRecords.push({
            id: note.id,
            iv: enc.iv,
            ciphertext: enc.ciphertext,
            updatedAt: note.updatedAt
          });
        }

        await dbWriteBatch({
          noteRecords,
          deleteNoteIds: deleteIds,
          deleteAttachmentIds
        });
        setSaveStatus('saved');
      });

    return state.saveQueue;
  }

  function structuredCloneNote(note) {
    return {
      ...note,
      tags: [...note.tags],
      richTree: note.richTree ? JSON.parse(JSON.stringify(note.richTree)) : null,
      attachments: (note.attachments || []).map((a) => ({ ...a })),
      history: (note.history || []).map((h) => ({
        ...h,
        richTree: h.richTree ? JSON.parse(JSON.stringify(h.richTree)) : null
      })),
      strokes: note.strokes.map((s) => ({
        tool: s.tool,
        color: s.color,
        size: s.size,
        points: s.points.map((p) => [p[0], p[1]])
      }))
    };
  }

  async function lockApp({ broadcast = true } = {}) {
    stopOngoingAudioRecording();
    const active = currentNote();
    if (active) maybeAutoSnapshot(active);

    try {
      await flushPendingSaves();
    } catch { /* Proceed with memory wipe */ }

    clearTimeout(state.autoLockTimer);
    revokeActiveBlobs();
    resetPendingFormats();

    state.dek = null;
    state.activeSlot = 0;
    state.notebooksRecordId = null;
    state.notes = [];
    state.notebooks = structuredCloneDefaultNotebooks();
    state.selectedId = null;
    state.dirtyNoteIds.clear();
    state.notebooksDirty = false;
    state.focusMode = false;

    $('appShell').classList.remove('note-open', 'focus-mode');
    $('noteTitleInput').value = '';
    $('noteTagsInput').value = '';
    $('noteBodyInput').replaceChildren();
    $('attachmentsGrid').replaceChildren();
    $('lightboxImage').removeAttribute('src');
    if (state.sketchPad) state.sketchPad.setStrokes([]);

    if (broadcast && syncChannel) {
      try { syncChannel.postMessage({ type: 'LOCK_ALL' }); } catch { /* Ignore */ }
    }
    showAuth();
  }

  function startAutoLock() {
    clearTimeout(state.autoLockTimer);
    if (!state.dek) return;
    const ms = (state.security.autoLockMinutes || 5) * 60 * 1000;
    state.autoLockTimer = setTimeout(() => {
      lockApp();
    }, ms);
  }

  function registerActivity() {
    if (!state.dek) return;
    if (!$('privacyShield').hidden) {
      $('privacyShield').hidden = true;
    }
    startAutoLock();
  }

  function persistSecurityPrefs() {
    try {
      localStorage.setItem('yn:security:v2', JSON.stringify(state.security));
    } catch { /* Session-only */ }
    startAutoLock();
  }

  /* ========================================================================
     Time-Machine Version History Snapshots (Preserves Rich Formatting!)
     ======================================================================== */
  function captureNoteSnapshot(note, { silent = false } = {}) {
    if (!note) return false;
    const bodyText = note.body || '';
    const titleText = note.title || '';
    if (!bodyText.trim() && !titleText.trim()) return false;

    const latest = note.history?.[0];
    const richJson = JSON.stringify(note.richTree || null);
    const latestRichJson = latest ? JSON.stringify(latest.richTree || null) : '';
    if (latest && latest.body === bodyText && latest.title === titleText && richJson === latestRichJson) {
      return false;
    }

    const snap = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      title: titleText,
      body: bodyText,
      richTree: note.richTree ? JSON.parse(richJson) : null,
      wordCount: countWords(bodyText)
    };
    note.history = [snap, ...(note.history || [])].slice(0, MAX_SNAPSHOTS_PER_NOTE);
    markNoteDirty(note.id);
    if (!silent) showToast(t('snapshotSaved'));
    return true;
  }

  function maybeAutoSnapshot(note) {
    if (!note || (!note.body.trim() && !note.title.trim())) return;
    const latest = note.history?.[0];
    if (!latest) {
      if (note.body.trim().length >= 30) captureNoteSnapshot(note, { silent: true });
      return;
    }
    const charDelta = Math.abs(note.body.length - latest.body.length);
    const ageMs = Date.now() - latest.timestamp;
    if ((charDelta >= 35 && ageMs >= 60 * 1000) || charDelta >= 180) {
      captureNoteSnapshot(note, { silent: true });
    }
  }

  function openHistoryDialog() {
    const note = currentNote();
    if (!note) return;
    renderHistoryModal(note);
    $('historyDialog').showModal();
  }

  function renderHistoryModal(note) {
    const listEl = $('historyList');
    listEl.replaceChildren();
    const snaps = note.history || [];

    const empty = snaps.length === 0;
    $('historyEmptyMsg').hidden = !empty;
    $('historySplitBox').hidden = empty;
    if (empty) {
      state.selectedSnapshotId = null;
      return;
    }

    if (!state.selectedSnapshotId || !snaps.some((s) => s.id === state.selectedSnapshotId)) {
      state.selectedSnapshotId = snaps[0].id;
    }

    for (const snap of snaps) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `history-item-btn${snap.id === state.selectedSnapshotId ? ' active' : ''}`;
      const timeSpan = document.createElement('span');
      timeSpan.className = 'history-item-time';
      timeSpan.textContent = dateLabel(snap.timestamp, true);
      const metaSpan = document.createElement('span');
      metaSpan.className = 'history-item-meta';
      metaSpan.textContent = t('words', { n: snap.wordCount });
      btn.append(timeSpan, metaSpan);
      btn.addEventListener('click', () => {
        state.selectedSnapshotId = snap.id;
        renderHistoryModal(note);
      });
      listEl.append(btn);
    }

    const chosen = snaps.find((s) => s.id === state.selectedSnapshotId) || snaps[0];
    $('historyPreviewTitle').textContent = chosen.title.trim() || t('untitled');
    $('historyPreviewBody').textContent = chosen.body || '—';
    $('restoreSnapshotBtn').hidden = false;
  }

  function restoreSelectedSnapshot() {
    const note = currentNote();
    if (!note || !state.selectedSnapshotId) return;
    const chosen = (note.history || []).find((s) => s.id === state.selectedSnapshotId);
    if (!chosen) return;

    captureNoteSnapshot(note, { silent: true });
    updateNoteFields(note.id, {
      title: chosen.title,
      body: chosen.body,
      richTree: chosen.richTree ? JSON.parse(JSON.stringify(chosen.richTree)) : null
    });
    renderEditor();
    $('historyDialog').close();
    showToast(t('snapshotRestored'));
  }

  /* ========================================================================
     Encrypted Image (EXIF-Stripped) & Voice Memo Attachments
     ======================================================================== */
  async function stripExifAndCompressImage(file) {
    const bitmapUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode error'));
        el.src = bitmapUrl;
      });
      const maxDim = 1600;
      let { naturalWidth: w, naturalHeight: h } = img;
      if (w > maxDim || h > maxDim) {
        const scale = Math.min(maxDim / w, maxDim / h);
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);

      const blob = await new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/webp', 0.86);
      });
      const outBlob = blob || (await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86)));
      const buf = await outBlob.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        mime: outBlob.type || 'image/webp'
      };
    } finally {
      URL.revokeObjectURL(bitmapUrl);
    }
  }

  async function addEncryptedAttachmentToCurrentNote({ bytes, mime, type, name }) {
    const note = currentNote();
    if (!note || !state.dek) return;
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      showToast(t('attachmentTooLarge'));
      return;
    }

    const attId = crypto.randomUUID();
    const enc = await CRYPTO.encryptBytes(bytes, state.dek, `att:${note.id}:${attId}`);
    const attRecord = {
      id: attId,
      noteId: note.id,
      iv: enc.iv,
      ciphertext: enc.ciphertext,
      createdAt: Date.now()
    };

    await dbWriteBatch({ attachmentRecords: [attRecord] });

    const meta = {
      id: attId,
      type,
      name: (name || type).slice(0, 80),
      mime,
      size: bytes.byteLength,
      createdAt: attRecord.createdAt
    };
    note.attachments = [...(note.attachments || []), meta];
    updateNoteFields(note.id, { attachments: note.attachments });
    await renderNoteAttachments(note);
    showToast(t('attachmentAdded'));
  }

  async function handleIncomingFiles(fileList) {
    const note = currentNote();
    if (!note || !fileList?.length) return;
    for (const file of Array.from(fileList)) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        showToast(t('attachmentTooLarge'));
        continue;
      }
      if (file.type.startsWith('image/')) {
        const { bytes, mime } = await stripExifAndCompressImage(file);
        await addEncryptedAttachmentToCurrentNote({
          bytes,
          mime,
          type: 'image',
          name: file.name || 'image'
        });
      } else if (file.type.startsWith('audio/')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await addEncryptedAttachmentToCurrentNote({
          bytes,
          mime: file.type,
          type: 'audio',
          name: file.name || 'audio'
        });
      }
    }
  }

  async function toggleVoiceRecording() {
    const note = currentNote();
    if (!note || !state.dek) return;

    if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
      state.mediaRecorder.stop();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast(t('micDenied'));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.mediaStream = stream;
      state.recordedChunks = [];
      const mime = MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.mediaRecorder = recorder;

      recorder.addEventListener('dataavailable', (e) => {
        if (e.data && e.data.size > 0) state.recordedChunks.push(e.data);
      });

      recorder.addEventListener('stop', async () => {
        const actualMime = recorder.mimeType || mime || 'audio/mp4';
        const blob = new Blob(state.recordedChunks, { type: actualMime });
        stopOngoingAudioRecording();
        if (blob.size > 0 && state.dek && currentNote()) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await addEncryptedAttachmentToCurrentNote({
            bytes,
            mime: actualMime,
            type: 'audio',
            name: `Voice-${new Date().toISOString().slice(11, 19)}`
          });
        }
      });

      recorder.start();
      $('recordAudioBtn').classList.add('record-active');
      $('recordAudioGlyph').textContent = '⏹';
      $('recordAudioLabel').textContent = t('stopRecording');
      showToast(t('recordingNow'));
    } catch {
      stopOngoingAudioRecording();
      showToast(t('micDenied'));
    }
  }

  async function removeAttachmentFromCurrentNote(attId) {
    const note = currentNote();
    if (!note) return;
    note.attachments = (note.attachments || []).filter((a) => a.id !== attId);
    updateNoteFields(note.id, { attachments: note.attachments });
    await flushPendingSaves([], [attId]);
    await renderNoteAttachments(note);
    showToast(t('attachmentRemoved'));
  }

  async function renderNoteAttachments(note) {
    revokeActiveBlobs();
    const section = $('attachmentsSection');
    const grid = $('attachmentsGrid');
    grid.replaceChildren();

    const list = note?.attachments || [];
    if (!list.length || !state.dek) {
      section.hidden = true;
      return;
    }

    section.hidden = false;
    const renderNoteId = note.id;

    for (const att of list) {
      try {
        const encRec = await dbGet(ATTACHMENTS_STORE, att.id);
        if (!encRec || currentNote()?.id !== renderNoteId || !state.dek) continue;
        const plainBytes = await CRYPTO.decryptBytes(encRec, state.dek, `att:${note.id}:${att.id}`);
        const blobUrl = URL.createObjectURL(new Blob([plainBytes], { type: att.mime }));
        plainBytes.fill(0);
        state.activeBlobUrls.push(blobUrl);

        const card = document.createElement('div');
        card.className = `att-card ${att.type === 'image' ? 'att-card-image' : 'att-card-audio'}`;

        if (att.type === 'image') {
          const img = document.createElement('img');
          img.src = blobUrl;
          img.alt = att.name;
          img.addEventListener('click', () => {
            $('lightboxImage').src = blobUrl;
            $('lightboxCaption').textContent = `${att.name} · ${Math.max(1, Math.round(att.size / 1024))} KB`;
            $('imageLightboxDialog').showModal();
          });
          card.append(img);
        } else {
          const icon = document.createElement('span');
          icon.textContent = '🎙';
          const audio = document.createElement('audio');
          audio.controls = true;
          audio.src = blobUrl;
          card.append(icon, audio);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'att-remove-btn';
        delBtn.title = t('deleteAttachment');
        delBtn.textContent = '✕';
        delBtn.addEventListener('click', () => removeAttachmentFromCurrentNote(att.id));
        card.append(delBtn);
        grid.append(card);
      } catch {
        // Ignore corrupted attachment
      }
    }
  }

  /* ========================================================================
     Note & Notebook CRUD
     ======================================================================== */
  function currentNote() {
    return state.notes.find((n) => n.id === state.selectedId) || null;
  }

  function createNote() {
    if (!state.dek) return;
    const prev = currentNote();
    if (prev) maybeAutoSnapshot(prev);
    resetPendingFormats();

    const now = Date.now();
    const targetNbId = state.activeNotebook || 'general';
    const nbObj = state.notebooks.find((nb) => nb.id === targetNbId);
    const note = normalizeNote({
      id: crypto.randomUUID(),
      title: '',
      body: '',
      richTree: null,
      tags: state.activeTag ? [state.activeTag] : [],
      notebookId: targetNbId,
      paperStyle: 'ruled',
      accentColor: nbObj?.color || 'ivory',
      fontFamily: 'sans',
      strokes: [],
      attachments: [],
      history: [],
      pinned: false,
      favorite: false,
      trashed: false,
      createdAt: now,
      updatedAt: now
    });
    state.notes.unshift(note);
    state.selectedId = note.id;
    if (state.filter === 'trash') state.filter = 'all';
    $('searchInput').value = '';
    $('clearSearchButton').hidden = true;
    state.search = '';
    renderAll();
    $('appShell').classList.add('note-open');
    $('noteTitleInput').focus();
    markNoteDirty(note.id);
    showToast(t('created'));
  }

  function updateNoteFields(id, patch, { rerenderShelf = true } = {}) {
    const note = state.notes.find((item) => item.id === id);
    if (!note) return;
    Object.assign(note, patch, { updatedAt: Date.now() });
    if (rerenderShelf) {
      renderList();
      renderSidebarCounts();
    } else {
      updateActiveCardInPlace(note);
    }
    markNoteDirty(note.id);
  }

  function moveCurrentNoteToTrash() {
    const note = currentNote();
    if (!note) return;
    if (!note.trashed) {
      note.trashed = true;
      note.trashedAt = Date.now();
      note.pinned = false;
      note.updatedAt = Date.now();
      state.selectedId = null;
      $('appShell').classList.remove('note-open');
      renderAll();
      markNoteDirty(note.id);
      showToast(t('movedToTrash'));
    } else {
      if (!confirm(t('confirmShred'))) return;
      const shredId = note.id;
      const attIds = (note.attachments || []).map((a) => a.id);
      state.notes = state.notes.filter((n) => n.id !== shredId);
      state.dirtyNoteIds.delete(shredId);
      state.selectedId = null;
      $('appShell').classList.remove('note-open');
      renderAll();
      flushPendingSaves([shredId], attIds).catch(() => setSaveStatus('error'));
      showToast(t('deletedPermanently'));
    }
  }

  function restoreCurrentNoteFromTrash() {
    const note = currentNote();
    if (!note || !note.trashed) return;
    note.trashed = false;
    note.trashedAt = null;
    note.updatedAt = Date.now();
    renderAll();
    markNoteDirty(note.id);
    showToast(t('restoredFromTrash'));
  }

  function emptyTrash() {
    const trashed = state.notes.filter((n) => n.trashed);
    if (!trashed.length || !confirm(t('confirmEmptyTrash'))) return;
    const shredIds = trashed.map((n) => n.id);
    const attIds = trashed.flatMap((n) => (n.attachments || []).map((a) => a.id));
    state.notes = state.notes.filter((n) => !n.trashed);
    for (const id of shredIds) state.dirtyNoteIds.delete(id);
    if (state.selectedId && shredIds.includes(state.selectedId)) {
      state.selectedId = null;
    }
    renderAll();
    flushPendingSaves(shredIds, attIds).catch(() => setSaveStatus('error'));
    showToast(t('trashEmptied'));
  }

  function createCustomNotebook(name, color) {
    const trimmed = name.trim().slice(0, 42);
    if (!trimmed) return;
    const nb = {
      id: `nb-${crypto.randomUUID().slice(0, 12)}`,
      name: trimmed,
      color: ACCENT_COLORS.includes(color) ? color : 'ocean',
      system: false
    };
    state.notebooks.push(nb);
    state.activeNotebook = nb.id;
    state.filter = 'all';
    state.activeTag = null;
    markNotebooksDirty();
    renderAll();
    showToast(t('notebookCreated'));
  }

  function deleteCustomNotebook(nbId) {
    const idx = state.notebooks.findIndex((nb) => nb.id === nbId && !nb.system);
    if (idx === -1) return;
    state.notebooks.splice(idx, 1);
    for (const note of state.notes) {
      if (note.notebookId === nbId) {
        note.notebookId = 'general';
        state.dirtyNoteIds.add(note.id);
      }
    }
    if (state.activeNotebook === nbId) state.activeNotebook = null;
    markNotebooksDirty();
    renderAll();
    showToast(t('notebookDeleted'));
  }

  /* ========================================================================
     Filtering, Sorting & Rendering
     ======================================================================== */
  function filteredNotes() {
    let items = state.notes.filter((note) =>
      state.filter === 'trash' ? note.trashed : !note.trashed
    );

    if (state.filter === 'pinned') items = items.filter((n) => n.pinned);
    if (state.filter === 'favorites') items = items.filter((n) => n.favorite);
    if (state.activeNotebook && state.filter !== 'trash') {
      items = items.filter((n) => n.notebookId === state.activeNotebook);
    }
    if (state.activeTag && state.filter !== 'trash') {
      items = items.filter((n) => n.tags.includes(state.activeTag));
    }

    const query = state.search.trim().toLocaleLowerCase();
    if (query) {
      items = items.filter((n) =>
        `${n.title} ${n.body} ${n.tags.join(' ')}`.toLocaleLowerCase().includes(query)
      );
    }

    if (state.sort === 'title') {
      items.sort((a, b) => (a.title || t('untitled')).localeCompare(b.title || t('untitled')));
    } else if (state.sort === 'created') {
      items.sort((a, b) => b.createdAt - a.createdAt);
    } else {
      items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    }
    return items;
  }

  function renderSidebarCounts() {
    const activeNotes = state.notes.filter((n) => !n.trashed);
    $('allCount').textContent = activeNotes.length;
    $('pinnedCount').textContent = activeNotes.filter((n) => n.pinned).length;
    $('favoriteCount').textContent = activeNotes.filter((n) => n.favorite).length;
    $('trashCount').textContent = state.notes.filter((n) => n.trashed).length;

    document.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.classList.toggle(
        'active',
        btn.dataset.filter === state.filter && !state.activeNotebook && !state.activeTag
      );
    });

    const nbContainer = $('notebookList');
    nbContainer.replaceChildren();
    for (const nb of state.notebooks) {
      const count = activeNotes.filter((n) => n.notebookId === nb.id).length;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `nav-item${state.activeNotebook === nb.id && state.filter !== 'trash' ? ' active' : ''}`;
      row.setAttribute('role', 'listitem');

      const dot = document.createElement('span');
      dot.className = `nb-cover-dot nb-cover-${nb.color}`;

      const label = document.createElement('span');
      label.className = 'nav-label';
      label.setAttribute('dir', 'auto');
      label.textContent = notebookDisplayName(nb);

      const badge = document.createElement('span');
      badge.className = 'nav-count';
      badge.textContent = count;

      row.append(dot, label);

      if (!nb.system) {
        const delBtn = document.createElement('span');
        delBtn.className = 'nb-delete-btn';
        delBtn.textContent = '✕';
        delBtn.title = 'Remove notebook';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteCustomNotebook(nb.id);
        });
        row.append(delBtn);
      }

      row.append(badge);
      row.addEventListener('click', () => {
        state.filter = 'all';
        state.activeTag = null;
        state.activeNotebook = state.activeNotebook === nb.id ? null : nb.id;
        renderAll();
      });
      nbContainer.append(row);
    }

    const select = $('noteNotebookSelect');
    const prevValue = select.value;
    select.replaceChildren();
    for (const nb of state.notebooks) {
      const opt = document.createElement('option');
      opt.value = nb.id;
      opt.textContent = `📒 ${notebookDisplayName(nb)}`;
      select.append(opt);
    }
    const note = currentNote();
    select.value = note ? note.notebookId : (prevValue || 'general');

    const tags = [...new Set(activeNotes.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b));
    const tagContainer = $('tagFilterList');
    tagContainer.replaceChildren();
    if (!tags.length) {
      const p = document.createElement('p');
      p.className = 'muted-small';
      p.textContent = t('tagsAppear');
      tagContainer.append(p);
    } else {
      for (const tag of tags) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tag-filter${state.activeTag === tag ? ' active' : ''}`;
        btn.setAttribute('dir', 'auto');
        btn.textContent = `#${tag}`;
        btn.addEventListener('click', () => {
          state.filter = 'all';
          state.activeNotebook = null;
          state.activeTag = state.activeTag === tag ? null : tag;
          renderAll();
        });
        tagContainer.append(btn);
      }
    }
  }

  function notePreviewText(note) {
    const clean = (note.body || '').replace(/\u200B/g, '').trim();
    if (clean) return clean.slice(0, 180);
    if (note.attachments?.length) return `📎 ${note.attachments.length}`;
    if (note.strokes?.length) return '✎ Ink sketch';
    if (note.tags.length) return `#${note.tags.join(' #')}`;
    return '—';
  }

  function updateActiveCardInPlace(note) {
    const card = $('noteList').querySelector(`[data-note-id="${CSS.escape(note.id)}"]`);
    if (!card) return;
    const titleEl = card.querySelector('.note-card-title');
    const previewEl = card.querySelector('.note-card-preview');
    const dateEl = card.querySelector('.note-card-date');
    if (titleEl) titleEl.textContent = note.title.trim() || t('untitled');
    if (previewEl) previewEl.textContent = notePreviewText(note);
    if (dateEl) dateEl.textContent = dateLabel(note.updatedAt);
  }

  function renderList() {
    const container = $('noteList');
    container.classList.toggle('is-grid', state.viewLayout === 'grid');
    container.classList.toggle('is-list', state.viewLayout === 'list');
    $('gridViewButton').classList.toggle('active', state.viewLayout === 'grid');
    $('listViewButton').classList.toggle('active', state.viewLayout === 'list');

    container.replaceChildren();
    const items = filteredNotes();

    if (state.filter === 'trash') {
      $('sectionHeading').textContent = t('trash');
    } else if (state.activeTag) {
      $('sectionHeading').textContent = t('tagFilter', { tag: state.activeTag });
    } else if (state.activeNotebook) {
      const nb = state.notebooks.find((x) => x.id === state.activeNotebook);
      $('sectionHeading').textContent = nb ? notebookDisplayName(nb) : t('allNotes');
    } else {
      $('sectionHeading').textContent = t(
        state.filter === 'pinned' ? 'pinned' : state.filter === 'favorites' ? 'favorites' : 'allNotes'
      );
    }

    $('noteCountLabel').textContent = items.length === 1 ? t('oneNote') : t('notesCount', { n: items.length });

    const isEmpty = items.length === 0;
    $('listEmpty').hidden = !isEmpty;
    container.hidden = isEmpty;

    if (isEmpty) {
      const isTrash = state.filter === 'trash';
      const hasQuery = Boolean(state.search || state.activeTag || state.activeNotebook || (state.filter !== 'all' && !isTrash));
      $('listEmptyTitle').textContent = isTrash
        ? t('trashEmptyTitle')
        : hasQuery
          ? t('noSearchResults')
          : t('nothingHere');
      $('listEmptyDesc').textContent = isTrash
        ? t('trashEmptyDesc')
        : hasQuery
          ? t('tryDifferentSearch')
          : t('createFirst');
      $('emptyCreateButton').hidden = isTrash;
      $('emptyTrashButton').hidden = true;
      return;
    }

    $('emptyTrashButton').hidden = state.filter !== 'trash';

    for (const note of items) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `note-card${note.id === state.selectedId ? ' selected' : ''}`;
      card.dataset.noteId = note.id;
      card.dataset.accent = note.accentColor || 'ivory';
      card.setAttribute('role', 'listitem');

      const top = document.createElement('div');
      top.className = 'note-card-top';

      const title = document.createElement('span');
      title.className = 'note-card-title';
      title.setAttribute('dir', 'auto');
      title.textContent = note.title.trim() || t('untitled');

      const badges = document.createElement('span');
      badges.className = 'note-card-badges';
      let badgeStr = '';
      if (note.attachments?.length) badgeStr += '📎 ';
      if (note.strokes?.length) badgeStr += '✎ ';
      if (note.pinned) badgeStr += '⌖ ';
      if (note.favorite) badgeStr += '★';
      badges.textContent = badgeStr.trim();

      top.append(title, badges);

      const preview = document.createElement('div');
      preview.className = 'note-card-preview';
      preview.setAttribute('dir', 'auto');
      preview.textContent = notePreviewText(note);

      const bottom = document.createElement('div');
      bottom.className = 'note-card-bottom';

      const date = document.createElement('span');
      date.className = 'note-card-date';
      date.textContent = dateLabel(note.updatedAt);

      const chipRow = document.createElement('span');
      chipRow.className = 'note-chip-row';
      note.tags.slice(0, 2).forEach((tag) => {
        const chip = document.createElement('span');
        chip.className = 'note-chip';
        chip.textContent = `#${tag}`;
        chipRow.append(chip);
      });

      bottom.append(date, chipRow);
      card.append(top, preview, bottom);
      card.addEventListener('click', () => selectNote(note.id));
      container.append(card);
    }
  }

  function selectNote(id) {
    const prev = currentNote();
    if (prev && prev.id !== id) {
      stopOngoingAudioRecording();
      maybeAutoSnapshot(prev);
    }
    resetPendingFormats();
    state.selectedId = id;
    renderEditor();
    renderList();
    $('appShell').classList.add('note-open');
    registerActivity();
  }

  function applyPaperAppearance(note) {
    const sheet = $('paperSheet');
    PAPER_STYLES.forEach((p) => sheet.classList.remove(`paper-${p}`));
    ACCENT_COLORS.forEach((c) => sheet.classList.remove(`accent-${c}`));
    FONTS.forEach((f) => sheet.classList.remove(`font-${f}`));

    sheet.classList.add(`paper-${note.paperStyle || 'ruled'}`);
    sheet.classList.add(`accent-${note.accentColor || 'ivory'}`);
    sheet.classList.add(`font-${note.fontFamily || 'sans'}`);

    $('paperStyleSelect').value = note.paperStyle || 'ruled';
    $('noteNotebookSelect').value = state.notebooks.some((nb) => nb.id === note.notebookId)
      ? note.notebookId
      : 'general';

    document.querySelectorAll('#colorSwatchRow .swatch-dot').forEach((dot) => {
      dot.classList.toggle('active', dot.dataset.color === (note.accentColor || 'ivory'));
    });
  }

  function syncBodyFromRichDom() {
    const note = currentNote();
    if (!note) return;
    const editorEl = $('noteBodyInput');
    const plain = EDITOR.extractPlainText(editorEl);
    const tree = EDITOR.serializeDomToTree(editorEl);
    if (!plain.trim() && (!tree.length || (tree.length === 1 && !editorEl.textContent.replace(/\u200B/g, '').trim() && !editorEl.querySelector('input[type="checkbox"], hr')))) {
      // Keep truly empty editor clean so CSS placeholder renders nicely when not typing
    }
    updateNoteFields(note.id, { body: plain, richTree: tree }, { rerenderShelf: false });
    updateNoteStats(note);
  }

  function renderEditor() {
    const note = currentNote();
    $('editorEmpty').hidden = Boolean(note);
    $('editorView').hidden = !note;
    if (!note) {
      revokeActiveBlobs();
      return;
    }

    applyPaperAppearance(note);

    $('noteTitleInput').value = note.title;
    $('noteTagsInput').value = note.tags.join(', ');

    const editorEl = $('noteBodyInput');
    if (Array.isArray(note.richTree) && note.richTree.length) {
      EDITOR.renderTreeToDom(editorEl, note.richTree, syncBodyFromRichDom);
    } else if (note.body) {
      EDITOR.renderPlainTextToDom(editorEl, note.body, syncBodyFromRichDom);
    } else {
      editorEl.replaceChildren();
    }

    updateNoteStats(note);
    refreshToolbarActiveStates();

    const isTrashed = Boolean(note.trashed);
    $('restoreTrashNoteButton').hidden = !isTrashed;
    $('pinNoteButton').hidden = isTrashed;
    $('favoriteNoteButton').hidden = isTrashed;

    $('pinNoteButton').classList.toggle('is-active', note.pinned);
    $('favoriteNoteButton').classList.toggle('is-active', note.favorite);
    $('pinNoteButton').title = note.pinned ? t('unpinNote') : t('pinNote');
    $('favoriteNoteButton').title = note.favorite ? t('removeFavorite') : t('addFavorite');
    $('deleteNoteButton').title = isTrashed ? t('shredNote') : t('moveToTrash');

    const hasStrokes = Array.isArray(note.strokes) && note.strokes.length > 0;
    const showSketch = state.sketchOpen || hasStrokes;
    $('sketchSection').hidden = !showSketch;
    $('sketchToggleButton').classList.toggle('is-active', showSketch);
    if (state.sketchPad) {
      state.sketchPad.setStrokes(note.strokes || []);
      if (showSketch) {
        requestAnimationFrame(() => state.sketchPad.resize());
      }
    }

    renderNoteAttachments(note);
  }

  function updateNoteStats(note) {
    $('noteDateLabel').textContent = `${t('recentlyUpdated')}: ${dateLabel(note.updatedAt)}`;
    $('wordCountLabel').textContent = t('words', { n: countWords(note.body) });
    $('charCountLabel').textContent = t('chars', { n: countChars(note.body) });
  }

  function renderAll() {
    if (state.selectedId && !currentNote()) state.selectedId = null;
    renderSidebarCounts();
    renderList();
    renderEditor();
  }

  /* ========================================================================
     Live WYSIWYG Formatting Engine (Safari & Chrome Focus-Safe!)
     ======================================================================== */
  function hasAncestorTag(node, tagNames) {
    const editorEl = $('noteBodyInput');
    let cur = node;
    while (cur && cur !== editorEl) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const tg = cur.tagName.toUpperCase();
        if (tagNames.includes(tg)) return true;
        if (tagNames.includes('MARK') && cur.style?.backgroundColor && cur.style.backgroundColor !== 'transparent' && cur.style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
          return true;
        }
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function queryDomFormatState(fmt) {
    const editorEl = $('noteBodyInput');
    const sel = window.getSelection();
    const inside = sel && sel.rangeCount > 0 && editorEl.contains(sel.anchorNode);
    if (!inside) return false;

    try {
      if (fmt === 'bold') return Boolean(EDITOR.findFormatAncestor(sel.anchorNode, editorEl, 'B')) || Boolean(document.queryCommandState('bold'));
      if (fmt === 'italic') return Boolean(EDITOR.findFormatAncestor(sel.anchorNode, editorEl, 'I')) || Boolean(document.queryCommandState('italic'));
      if (fmt === 'underline') return Boolean(EDITOR.findFormatAncestor(sel.anchorNode, editorEl, 'U')) || Boolean(document.queryCommandState('underline'));
      if (fmt === 'strike') return Boolean(EDITOR.findFormatAncestor(sel.anchorNode, editorEl, 'S')) || Boolean(document.queryCommandState('strikeThrough'));
      if (fmt === 'highlight') return Boolean(EDITOR.findFormatAncestor(sel.anchorNode, editorEl, 'MARK'));
      if (fmt === 'h1') return hasAncestorTag(sel.anchorNode, ['H1']);
      if (fmt === 'h2') return hasAncestorTag(sel.anchorNode, ['H2']);
      if (fmt === 'bullet') return hasAncestorTag(sel.anchorNode, ['UL']) || Boolean(document.queryCommandState('insertUnorderedList'));
      if (fmt === 'number') return hasAncestorTag(sel.anchorNode, ['OL']) || Boolean(document.queryCommandState('insertOrderedList'));
      if (fmt === 'quote') return hasAncestorTag(sel.anchorNode, ['BLOCKQUOTE']);
    } catch { /* Ignore */ }
    return false;
  }

  function refreshToolbarActiveStates() {
    ['bold', 'italic', 'underline', 'strike', 'highlight', 'h1', 'h2', 'bullet', 'number', 'quote'].forEach((fmt) => {
      const btn = document.querySelector(`#formatToolbar [data-fmt="${fmt}"]`);
      if (btn) btn.classList.toggle('is-active', queryDomFormatState(fmt));
    });
  }

  function applyFormatting(type) {
    const note = currentNote();
    if (!note) return;
    const editorEl = $('noteBodyInput');
    const inlineTagMap = { bold: 'B', italic: 'I', underline: 'U', strike: 'S', highlight: 'MARK' };

    if (type in inlineTagMap) {
      EDITOR.toggleInlineStyle(editorEl, inlineTagMap[type]);
      syncBodyFromRichDom();
      refreshToolbarActiveStates();
      return;
    }

    const sel = EDITOR.ensureSelectionInside(editorEl);

    switch (type) {
      case 'h1':
        document.execCommand('formatBlock', false, queryDomFormatState('h1') ? 'DIV' : 'H1');
        break;
      case 'h2':
        document.execCommand('formatBlock', false, queryDomFormatState('h2') ? 'DIV' : 'H2');
        break;
      case 'p':
        document.execCommand('formatBlock', false, 'DIV');
        break;
      case 'bullet':
        document.execCommand('insertUnorderedList', false, null);
        break;
      case 'number':
        document.execCommand('insertOrderedList', false, null);
        break;
      case 'quote':
        document.execCommand('formatBlock', false, queryDomFormatState('quote') ? 'DIV' : 'BLOCKQUOTE');
        break;
      case 'hr':
        document.execCommand('insertHorizontalRule', false, null);
        break;
      case 'task': {
        const row = EDITOR.createChecklistRow('', false, syncBodyFromRichDom);
        const range = sel.getRangeAt(0);
        let block = range.startContainer;
        while (block && block.parentNode && block.parentNode !== editorEl) {
          block = block.parentNode;
        }
        if (block && block.parentNode === editorEl) {
          if (!(block.textContent || '').replace(/\u200B/g, '').trim()) {
            block.replaceWith(row);
          } else {
            block.after(row);
          }
        } else {
          editorEl.append(row);
        }
        const textSpan = row.querySelector('.yn-check-text');
        const nextRange = document.createRange();
        nextRange.selectNodeContents(textSpan);
        nextRange.collapse(false);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        break;
      }
      case 'date': {
        const stamp = new Intl.DateTimeFormat(state.language === 'bn' ? 'bn-BD' : undefined, {
          dateStyle: 'medium',
          timeStyle: 'short'
        }).format(new Date());
        document.execCommand('insertText', false, stamp);
        break;
      }
      default:
        return;
    }

    syncBodyFromRichDom();
    refreshToolbarActiveStates();
  }

  /* ========================================================================
     Encrypted Backup Export & Restore
     ======================================================================== */
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1800);
  }

  async function exportBackup() {
    try {
      await flushPendingSaves();
      const header = await dbGet(META_STORE, 'vault-header');
      if (!header) throw new Error('No vault header');

      let noteRecords = await dbGetAll(NOTES_STORE);
      let attachmentRecords = await dbGetAll(ATTACHMENTS_STORE);
      const exportHeader = { ...header, biometric: null };

      if (state.activeSlot === 1) {
        const decoyNoteIds = new Set(state.notes.map((n) => n.id));
        if (state.notebooksRecordId) decoyNoteIds.add(state.notebooksRecordId);
        noteRecords = noteRecords.filter((r) => decoyNoteIds.has(r.id));
        attachmentRecords = attachmentRecords.filter((a) => decoyNoteIds.has(a.noteId));
      }

      const backup = {
        format: 'your-note-encrypted-backup',
        version: 2,
        exportedAt: new Date().toISOString(),
        header: exportHeader,
        notes: noteRecords,
        attachments: attachmentRecords
      };
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(
        new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }),
        `your-note-vault-${stamp}.ynvault.json`
      );
      showToast(t('backupDone'));
    } catch {
      showToast(t('backupFailed'));
    }
  }

  function isValidBackupObject(obj) {
    if (!obj || obj.format !== 'your-note-encrypted-backup') return false;
    if (obj.version === 2) {
      const hasMultiSlots = Array.isArray(obj.header?.slots) && obj.header.slots.length >= 2;
      const hasSingleSlot = typeof obj.header?.salt === 'string' && typeof obj.header?.wrappedDek === 'string';
      return Boolean(obj.header?.version === 2 && (hasMultiSlots || hasSingleSlot) && Array.isArray(obj.notes));
    }
    if (obj.version === 1) {
      return Boolean(
        obj.vault?.version === 1 &&
        typeof obj.vault.salt === 'string' &&
        typeof obj.vault.iv === 'string' &&
        typeof obj.vault.ciphertext === 'string'
      );
    }
    return false;
  }

  async function beginRestore(file) {
    try {
      if (file.size > 80 * 1024 * 1024) throw new Error('Backup exceeds 80 MB');
      const parsed = JSON.parse(await file.text());
      if (!isValidBackupObject(parsed)) throw new Error('Invalid backup format');
      state.pendingBackup = parsed;
      $('restorePasswordInput').value = '';
      $('restoreMessage').textContent = '';
      $('restoreDialog').showModal();
      $('restorePasswordInput').focus();
    } catch {
      showToast(t('invalidBackup'));
    }
  }

  async function confirmRestore(event) {
    event.preventDefault();
    if (!state.pendingBackup) return;
    const btn = $('confirmRestoreButton');
    btn.disabled = true;
    $('restoreMessage').textContent = '';

    try {
      if (state.dek) await flushPendingSaves();
      const password = $('restorePasswordInput').value;
      const backup = state.pendingBackup;

      if (backup.version === 2) {
        const cleanHeader = { ...backup.header, biometric: null };
        const { dek, slotIndex, notebooksRecordId } = await CRYPTO.unlockVaultKeys(password, cleanHeader);
        await dbReplaceEntireVault({
          header: cleanHeader,
          encryptedNotebooksMeta: backup.notebooks || null,
          encryptedNotes: backup.notes || [],
          encryptedAttachments: Array.isArray(backup.attachments) ? backup.attachments : []
        });
        const { notebooks, notes } = await loadDecryptedVault(dek, notebooksRecordId);
        state.header = cleanHeader;
        state.legacyRecord = null;
        state.dek = dek;
        state.activeSlot = slotIndex;
        state.notebooksRecordId = notebooksRecordId;
        state.notebooks = notebooks;
        state.notes = notes;
      } else {
        const v1Notes = (await CRYPTO.decryptLegacyV1(backup.vault, password)).map(normalizeNote);
        const { dek, header, slotIndex, notebooksRecordId } = await CRYPTO.createVaultKeys(password);
        const notebooks = structuredCloneDefaultNotebooks();
        const slotRecords = await buildSlotNoteRecords(dek, notebooksRecordId, v1Notes, notebooks);
        await dbReplaceEntireVault({ header, encryptedNotes: slotRecords });
        state.header = header;
        state.legacyRecord = null;
        state.dek = dek;
        state.activeSlot = slotIndex;
        state.notebooksRecordId = notebooksRecordId;
        state.notebooks = notebooks;
        state.notes = v1Notes;
      }

      state.selectedId = null;
      state.filter = 'all';
      state.activeNotebook = null;
      state.activeTag = null;
      state.search = '';
      $('searchInput').value = '';
      $('restoreDialog').close();
      state.pendingBackup = null;
      showApp();
      showToast(t('restoreSuccess'));
    } catch {
      $('restoreMessage').textContent = t('restoreFailed');
    } finally {
      btn.disabled = false;
    }
  }

  function exportCurrentNote() {
    const note = currentNote();
    if (!note) return;
    const title = note.title.trim() || t('untitled');
    const tagLine = note.tags.length ? `Tags: ${note.tags.map((x) => `#${x}`).join(', ')}\n\n` : '';
    const markdown = `# ${title}\n\n${tagLine}${note.body}\n`;
    const safeName = title.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 64) || 'note';
    downloadBlob(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), `${safeName}.md`);
    showToast(t('textExported'));
  }

  /* ========================================================================
     Security Center: Biometrics, Decoy Vault, Key Rotation & Shredder
     ======================================================================== */
  function openSecurityDialog() {
    $('autoLockSelect').value = String(state.security.autoLockMinutes || 5);
    $('lockOnHideToggle').checked = Boolean(state.security.lockOnHide);
    $('blurOnUnfocusToggle').checked = Boolean(state.security.blurOnUnfocus);

    const isPrimarySession = state.activeSlot === 0;
    $('decoyVaultSection').hidden = !isPrimarySession;
    $('biometricSection').hidden = !isPrimarySession;

    if (isPrimarySession) {
      const hasBio = Boolean(state.header?.biometric?.credentialId);
      const supported = CRYPTO.isWebAuthnSupported();
      $('biometricStatusText').textContent = !supported
        ? t('secBioUnsupported')
        : hasBio
          ? t('secBioActive')
          : t('secBioInactive');
      $('bioEnrollRow').hidden = !supported || hasBio;
      $('disableBiometricBtn').hidden = !hasBio;
      $('bioConfirmPassInput').value = '';
      $('biometricMessage').textContent = '';

      $('decoyPrimaryPassInput').value = '';
      $('decoyNewPassInput').value = '';
      $('decoyConfirmPassInput').value = '';
      $('decoyMessage').textContent = '';
    }

    $('rotatePassMessage').textContent = '';
    $('currentPassInput').value = '';
    $('newPassInput').value = '';
    $('confirmNewPassInput').value = '';
    $('wipeConfirmInput').value = '';
    $('securityDialog').showModal();
  }

  async function handleEnrollBiometric() {
    if (!state.dek || !state.header || state.activeSlot !== 0) return;
    const pass = $('bioConfirmPassInput').value;
    $('biometricMessage').textContent = '';
    if (!pass) {
      $('bioConfirmPassInput').focus();
      return;
    }
    $('enableBiometricBtn').disabled = true;
    try {
      const nextHeader = await CRYPTO.enrollBiometricUnlock(pass, state.header);
      await dbWriteBatch({ metaRecords: [nextHeader] });
      state.header = nextHeader;
      $('bioConfirmPassInput').value = '';
      openSecurityDialog();
      showToast(t('secBioEnrolledToast'));
    } catch (err) {
      $('biometricMessage').textContent =
        err?.message === 'PRF_UNSUPPORTED' ? t('secBioUnsupported') : t('secRotateError');
    } finally {
      $('enableBiometricBtn').disabled = false;
    }
  }

  async function handleDisableBiometric() {
    if (!state.header) return;
    const nextHeader = { ...state.header, biometric: null, updatedAt: new Date().toISOString() };
    await dbWriteBatch({ metaRecords: [nextHeader] });
    state.header = nextHeader;
    openSecurityDialog();
    showToast(t('secBioRemovedToast'));
  }

  async function handleConfigureDecoy(event) {
    event.preventDefault();
    if (!state.dek || !state.header || state.activeSlot !== 0) return;

    const primaryPass = $('decoyPrimaryPassInput').value;
    const decoyPass = $('decoyNewPassInput').value;
    const confirmDecoy = $('decoyConfirmPassInput').value;
    $('decoyMessage').textContent = '';

    if (Array.from(decoyPass).length < 10) {
      $('decoyMessage').textContent = t('passwordLength');
      return;
    }
    if (decoyPass !== confirmDecoy) {
      $('decoyMessage').textContent = t('passwordMismatch');
      return;
    }
    if (primaryPass === decoyPass) {
      $('decoyMessage').textContent = t('secDecoySameError');
      return;
    }

    $('saveDecoyBtn').disabled = true;
    try {
      await flushPendingSaves();
      const { header: nextHeader, decoyDek, decoyNotebooksRecordId } = await CRYPTO.configureDecoySlot(
        primaryPass,
        decoyPass,
        state.header
      );

      const now = Date.now();
      const sampleDecoyNote = normalizeNote({
        id: crypto.randomUUID(),
        title: state.language === 'bn' ? 'সাপ্তাহিক কাজের তালিকা' : 'Weekly Reading & Errands',
        body: state.language === 'bn'
          ? '- [x] লাইব্রেরি থেকে বই আনা\n- [ ] বাজার করা (চা, ফল, খাতা)\n- [ ] সপ্তাহান্তে ডেস্ক গুছানো'
          : '- [x] Return library books\n- [ ] Groceries: coffee, fruit, notebooks\n- [ ] Organize desk over the weekend',
        tags: ['list'],
        notebookId: 'general',
        paperStyle: 'ruled',
        accentColor: 'sage',
        createdAt: now,
        updatedAt: now
      });

      const decoyRecords = await buildSlotNoteRecords(
        decoyDek,
        decoyNotebooksRecordId,
        [sampleDecoyNote],
        structuredCloneDefaultNotebooks()
      );

      await dbWriteBatch({
        metaRecords: [nextHeader],
        noteRecords: decoyRecords
      });
      state.header = nextHeader;

      $('decoyPrimaryPassInput').value = '';
      $('decoyNewPassInput').value = '';
      $('decoyConfirmPassInput').value = '';
      $('securityDialog').close();
      showToast(t('secDecoySuccess'));
    } catch {
      $('decoyMessage').textContent = t('secRotateError');
    } finally {
      $('saveDecoyBtn').disabled = false;
    }
  }

  async function handleRotatePassword(event) {
    event.preventDefault();
    if (!state.dek || !state.header) return;

    const currentPass = $('currentPassInput').value;
    const newPass = $('newPassInput').value;
    const confirmPass = $('confirmNewPassInput').value;
    $('rotatePassMessage').textContent = '';

    if (Array.from(newPass).length < 10) {
      $('rotatePassMessage').textContent = t('passwordLength');
      return;
    }
    if (newPass !== confirmPass) {
      $('rotatePassMessage').textContent = t('passwordMismatch');
      return;
    }

    $('rotatePassBtn').disabled = true;
    try {
      await flushPendingSaves();
      const oldDek = state.dek;
      const oldNbRecordId = state.notebooksRecordId;

      const {
        dek: nextDek,
        header: nextHeader,
        notebooksRecordId: nextNbRecordId
      } = await CRYPTO.rotateMasterPassword(currentPass, newPass, state.header, state.activeSlot);

      const noteRecords = await buildSlotNoteRecords(nextDek, nextNbRecordId, state.notes, state.notebooks);
      const deleteNoteIds = oldNbRecordId && oldNbRecordId !== nextNbRecordId ? [oldNbRecordId] : [];

      const attachmentRecords = [];
      for (const note of state.notes) {
        for (const att of note.attachments || []) {
          const existingAtt = await dbGet(ATTACHMENTS_STORE, att.id);
          if (existingAtt) {
            const plainBytes = await CRYPTO.decryptBytes(existingAtt, oldDek, `att:${note.id}:${att.id}`);
            const reEnc = await CRYPTO.encryptBytes(plainBytes, nextDek, `att:${note.id}:${att.id}`);
            plainBytes.fill(0);
            attachmentRecords.push({
              id: att.id,
              noteId: note.id,
              iv: reEnc.iv,
              ciphertext: reEnc.ciphertext,
              createdAt: existingAtt.createdAt
            });
          }
        }
      }

      await dbWriteBatch({
        metaRecords: [nextHeader],
        noteRecords,
        deleteNoteIds,
        attachmentRecords
      });

      state.dek = nextDek;
      state.header = nextHeader;
      state.notebooksRecordId = nextNbRecordId;

      $('currentPassInput').value = '';
      $('newPassInput').value = '';
      $('confirmNewPassInput').value = '';
      $('securityDialog').close();

      if (syncChannel) {
        try { syncChannel.postMessage({ type: 'LOCK_ALL' }); } catch { /* Ignore */ }
      }
      showToast(t('secRotateSuccess'));
    } catch {
      $('rotatePassMessage').textContent = t('secRotateError');
    } finally {
      $('rotatePassBtn').disabled = false;
    }
  }

  async function handleEmergencyWipe() {
    if ($('wipeConfirmInput').value.trim() !== 'DELETE') {
      $('wipeConfirmInput').focus();
      return;
    }
    await dbClearAll();
    state.header = null;
    state.legacyRecord = null;
    $('wipeConfirmInput').value = '';
    $('securityDialog').close();
    await lockApp({ broadcast: true });
    showToast(t('secWiped'));
  }

  function parseTags(value) {
    return [
      ...new Set(
        value
          .split(',')
          .map((tag) => tag.trim().replace(/^#/, '').slice(0, 32))
          .filter(Boolean)
      )
    ].slice(0, 15);
  }

  /* ========================================================================
     Event Bindings
     ======================================================================== */
  function bindEvents() {
    $('authForm').addEventListener('submit', handleAuth);
    $('biometricUnlockBtn').addEventListener('click', handleBiometricUnlock);
    $('passwordInput').addEventListener('input', (e) => updateEntropyMeter(e.target.value));
    $('togglePasswordBtn').addEventListener('click', () => {
      const input = $('passwordInput');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      $('togglePasswordBtn').textContent = show ? t('hidePassword') : t('showPassword');
    });
    $('generatePassphraseBtn').addEventListener('click', () => {
      const phrase = CRYPTO.generatePassphrase();
      $('passwordInput').type = 'text';
      $('togglePasswordBtn').textContent = t('hidePassword');
      $('passwordInput').value = phrase;
      $('confirmPasswordInput').value = phrase;
      updateEntropyMeter(phrase);
      showToast(t('passphraseGenerated'));
    });
    $('authRestoreButton').addEventListener('click', () => $('restoreFileInput').click());

    $('themeButton').addEventListener('click', cycleTheme);
    $('languageButton').addEventListener('click', () => {
      setLanguage(state.language === 'en' ? 'bn' : 'en');
      showToast(t('languageChanged'));
    });
    $('lockButton').addEventListener('click', () => lockApp());
    $('securityBadgeBtn').addEventListener('click', () => {
      if (state.dek) openSecurityDialog();
    });

    $('createNoteButton').addEventListener('click', createNote);
    $('mobileCreateButton').addEventListener('click', createNote);
    $('emptyCreateButton').addEventListener('click', createNote);
    $('editorCreateButton').addEventListener('click', createNote);
    $('emptyTrashButton').addEventListener('click', emptyTrash);
    $('backToNotesButton').addEventListener('click', () => $('appShell').classList.remove('note-open'));

    document.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter;
        state.activeNotebook = null;
        state.activeTag = null;
        renderAll();
      });
    });

    $('gridViewButton').addEventListener('click', () => {
      state.viewLayout = 'grid';
      try { localStorage.setItem('yn:layout', 'grid'); } catch {}
      renderList();
    });
    $('listViewButton').addEventListener('click', () => {
      state.viewLayout = 'list';
      try { localStorage.setItem('yn:layout', 'list'); } catch {}
      renderList();
    });

    $('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      $('clearSearchButton').hidden = !state.search.length;
      renderList();
    });
    $('clearSearchButton').addEventListener('click', () => {
      state.search = '';
      $('searchInput').value = '';
      $('clearSearchButton').hidden = true;
      renderList();
      $('searchInput').focus();
    });
    $('sortSelect').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderList();
    });

    $('focusModeButton').addEventListener('click', () => {
      state.focusMode = !state.focusMode;
      $('appShell').classList.toggle('focus-mode', state.focusMode);
      $('focusModeLabel').textContent = state.focusMode ? t('exitFocus') : t('focusMode');
      if (state.sketchPad && !$('sketchSection').hidden) {
        setTimeout(() => state.sketchPad.resize(), 240);
      }
    });

    $('noteNotebookSelect').addEventListener('change', (e) => {
      const note = currentNote();
      if (note) updateNoteFields(note.id, { notebookId: e.target.value });
    });
    $('paperStyleSelect').addEventListener('change', (e) => {
      const note = currentNote();
      if (!note) return;
      updateNoteFields(note.id, { paperStyle: e.target.value }, { rerenderShelf: false });
      applyPaperAppearance(note);
    });
    document.querySelectorAll('#colorSwatchRow .swatch-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const note = currentNote();
        if (!note) return;
        updateNoteFields(note.id, { accentColor: dot.dataset.color });
        applyPaperAppearance(note);
      });
    });
    $('fontCycleButton').addEventListener('mousedown', (e) => e.preventDefault());
    $('fontCycleButton').addEventListener('click', () => {
      const note = currentNote();
      if (!note) return;
      const nextFont = FONTS[(FONTS.indexOf(note.fontFamily || 'sans') + 1) % FONTS.length];
      updateNoteFields(note.id, { fontFamily: nextFont }, { rerenderShelf: false });
      applyPaperAppearance(note);
    });

    // Safari-safe Formatting Ribbon: prevent mousedown focus theft so Bold/Italic apply live!
    document.querySelectorAll('#formatToolbar [data-fmt]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      btn.addEventListener('click', () => {
        applyFormatting(btn.dataset.fmt);
      });
    });

    $('noteTitleInput').addEventListener('input', (e) => {
      const note = currentNote();
      if (!note) return;
      updateNoteFields(note.id, { title: e.target.value }, { rerenderShelf: false });
      updateNoteStats(note);
      registerActivity();
    });

    // Live WYSIWYG Rich-Text Editor events
    const editorEl = $('noteBodyInput');

    editorEl.addEventListener('input', () => {
      syncBodyFromRichDom();
      refreshToolbarActiveStates();
      registerActivity();
    });

    editorEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      // Smart Enter continuation for interactive checklist rows
      if (e.key === 'Enter' && !e.shiftKey) {
        const sel = window.getSelection();
        const checkRow = sel?.anchorNode?.nodeType === Node.ELEMENT_NODE
          ? sel.anchorNode.closest('.yn-check-row')
          : sel?.anchorNode?.parentElement?.closest('.yn-check-row');
        if (checkRow) {
          e.preventDefault();
          const txt = (checkRow.textContent || '').replace(/\u200B/g, '').trim();
          if (!txt) {
            // Empty checklist row + Enter -> exit checklist to normal paragraph line
            const p = document.createElement('div');
            p.setAttribute('dir', 'auto');
            p.append(document.createElement('br'));
            checkRow.replaceWith(p);
            const r = document.createRange();
            r.setStart(p, 0);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
          } else {
            const nextRow = EDITOR.createChecklistRow('', false, syncBodyFromRichDom);
            checkRow.after(nextRow);
            const span = nextRow.querySelector('.yn-check-text');
            const r = document.createRange();
            r.selectNodeContents(span);
            r.collapse(false);
            sel.removeAllRanges();
            sel.addRange(r);
          }
          syncBodyFromRichDom();
        }
      }
    });

    editorEl.addEventListener('mouseup', () => {
      EDITOR.preserveEmptyCarrierCaret(editorEl);
      refreshToolbarActiveStates();
    });

    editorEl.addEventListener('keyup', () => {
      refreshToolbarActiveStates();
    });

    editorEl.addEventListener('paste', (e) => {
      EDITOR.handleSafePaste(e, editorEl, syncBodyFromRichDom);
    });

    document.addEventListener('selectionchange', () => {
      if (document.activeElement === editorEl) {
        refreshToolbarActiveStates();
      }
    });

    $('noteTagsInput').addEventListener('change', (e) => {
      const note = currentNote();
      if (!note) return;
      const parsed = parseTags(e.target.value);
      e.target.value = parsed.join(', ');
      updateNoteFields(note.id, { tags: parsed }, { rerenderShelf: true });
    });

    // Media Attachments & Voice Recorder
    $('attachImageBtn').addEventListener('click', () => $('imageFileInput').click());
    $('imageFileInput').addEventListener('change', (e) => {
      if (e.target.files?.length) handleIncomingFiles(e.target.files);
      e.target.value = '';
    });
    $('recordAudioBtn').addEventListener('click', toggleVoiceRecording);
    $('closeLightboxBtn').addEventListener('click', () => $('imageLightboxDialog').close());

    $('paperSheet').addEventListener('paste', (e) => {
      const files = Array.from(e.clipboardData?.files || []).filter(
        (f) => f.type.startsWith('image/') || f.type.startsWith('audio/')
      );
      if (files.length) {
        e.preventDefault();
        handleIncomingFiles(files);
      }
    });
    $('paperSheet').addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    $('paperSheet').addEventListener('drop', (e) => {
      if (e.dataTransfer?.files?.length) {
        e.preventDefault();
        handleIncomingFiles(e.dataTransfer.files);
      }
    });

    // Time-Machine Version History
    $('historyButton').addEventListener('click', openHistoryDialog);
    $('closeHistoryBtn').addEventListener('click', () => $('historyDialog').close());
    $('createSnapshotBtn').addEventListener('click', () => {
      const note = currentNote();
      if (!note) return;
      captureNoteSnapshot(note, { silent: false });
      renderHistoryModal(note);
    });
    $('restoreSnapshotBtn').addEventListener('click', restoreSelectedSnapshot);

    // Pin, Favorite, Export, Trash
    $('pinNoteButton').addEventListener('click', () => {
      const note = currentNote();
      if (!note) return;
      updateNoteFields(note.id, { pinned: !note.pinned });
      renderEditor();
    });
    $('favoriteNoteButton').addEventListener('click', () => {
      const note = currentNote();
      if (!note) return;
      updateNoteFields(note.id, { favorite: !note.favorite });
      renderEditor();
    });
    $('exportNoteButton').addEventListener('click', exportCurrentNote);
    $('deleteNoteButton').addEventListener('click', moveCurrentNoteToTrash);
    $('restoreTrashNoteButton').addEventListener('click', restoreCurrentNoteFromTrash);

    // Sketchpad
    state.sketchPad = SKETCH.createSketchPad({
      canvas: $('sketchCanvas'),
      onChange: (strokes) => {
        const note = currentNote();
        if (!note) return;
        updateNoteFields(note.id, { strokes }, { rerenderShelf: false });
        registerActivity();
      }
    });

    $('sketchToggleButton').addEventListener('click', () => {
      const section = $('sketchSection');
      const nextOpen = section.hidden;
      state.sketchOpen = nextOpen;
      section.hidden = !nextOpen;
      $('sketchToggleButton').classList.toggle('is-active', nextOpen);
      if (nextOpen) {
        requestAnimationFrame(() => state.sketchPad.resize());
      }
    });

    document.querySelectorAll('[data-sketch-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-sketch-tool]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.sketchPad.setTool(btn.dataset.sketchTool);
      });
    });

    document.querySelectorAll('[data-ink]').forEach((dot) => {
      dot.addEventListener('click', () => {
        document.querySelectorAll('[data-ink]').forEach((d) => d.classList.remove('active'));
        dot.classList.add('active');
        state.sketchPad.setColor(dot.dataset.ink);
        const eraserActive = document.querySelector('[data-sketch-tool="eraser"]').classList.contains('active');
        if (eraserActive) {
          document.querySelectorAll('[data-sketch-tool]').forEach((b) => b.classList.remove('active'));
          document.querySelector('[data-sketch-tool="pen"]').classList.add('active');
        }
      });
    });

    $('sketchSizeInput').addEventListener('input', (e) => state.sketchPad.setSize(e.target.value));
    $('sketchUndoBtn').addEventListener('click', () => state.sketchPad.undo());
    $('sketchRedoBtn').addEventListener('click', () => state.sketchPad.redo());
    $('sketchClearBtn').addEventListener('click', () => {
      if (!state.sketchPad.hasStrokes() || confirm(t('confirmClearSketch'))) {
        state.sketchPad.clear();
      }
    });
    window.addEventListener('resize', () => {
      if (state.sketchPad && !$('sketchSection').hidden) state.sketchPad.resize();
    });

    // Notebooks modal
    $('addNotebookButton').addEventListener('click', () => {
      $('notebookNameInput').value = '';
      $('notebookDialog').showModal();
      $('notebookNameInput').focus();
    });
    $('cancelNotebookBtn').addEventListener('click', () => $('notebookDialog').close());
    document.querySelectorAll('#newNotebookSwatches .swatch-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        document.querySelectorAll('#newNotebookSwatches .swatch-dot').forEach((d) => d.classList.remove('active'));
        dot.classList.add('active');
        state.newNotebookColor = dot.dataset.nbColor;
      });
    });
    $('notebookDialogForm').addEventListener('submit', (e) => {
      e.preventDefault();
      createCustomNotebook($('notebookNameInput').value, state.newNotebookColor);
      $('notebookDialog').close();
    });

    // Backup & Restore
    $('backupButton').addEventListener('click', exportBackup);
    $('restoreButton').addEventListener('click', () => $('restoreFileInput').click());
    $('restoreFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) beginRestore(file);
      e.target.value = '';
    });
    $('restoreDialogForm').addEventListener('submit', confirmRestore);
    $('cancelRestoreButton').addEventListener('click', () => {
      state.pendingBackup = null;
      $('restoreDialog').close();
    });

    // Security Center
    $('openSecurityButton').addEventListener('click', openSecurityDialog);
    $('closeSecurityBtn').addEventListener('click', () => $('securityDialog').close());
    $('autoLockSelect').addEventListener('change', (e) => {
      state.security.autoLockMinutes = Number(e.target.value) || 5;
      persistSecurityPrefs();
    });
    $('lockOnHideToggle').addEventListener('change', (e) => {
      state.security.lockOnHide = e.target.checked;
      persistSecurityPrefs();
    });
    $('blurOnUnfocusToggle').addEventListener('change', (e) => {
      state.security.blurOnUnfocus = e.target.checked;
      persistSecurityPrefs();
    });
    $('enableBiometricBtn').addEventListener('click', handleEnrollBiometric);
    $('disableBiometricBtn').addEventListener('click', handleDisableBiometric);
    $('decoyVaultForm').addEventListener('submit', handleConfigureDecoy);
    $('changePasswordForm').addEventListener('submit', handleRotatePassword);
    $('wipeVaultButton').addEventListener('click', handleEmergencyWipe);

    // Activity & Safari-safe Privacy Shield (never triggers when native dialogs/dropdowns open)
    ['pointerdown', 'keydown', 'touchstart'].forEach((type) => {
      document.addEventListener(type, registerActivity, { passive: true });
    });
    $('privacyShield').addEventListener('click', () => {
      $('privacyShield').hidden = true;
    });
    window.addEventListener('blur', () => {
      if (!state.dek || !state.security.blurOnUnfocus) return;
      setTimeout(() => {
        const anyModalOpen = Boolean(document.querySelector('dialog[open]'));
        if (state.dek && state.security.blurOnUnfocus && !document.hasFocus() && !anyModalOpen) {
          $('privacyShield').hidden = false;
        }
      }, 180);
    });
    window.addEventListener('focus', () => {
      $('privacyShield').hidden = true;
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && state.dek) {
        if (state.security.lockOnHide) {
          lockApp();
        } else {
          flushPendingSaves();
        }
      }
    });

    // IME-safe keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;

      if (mod && event.shiftKey && key === 'l' && state.dek) {
        event.preventDefault();
        lockApp();
        return;
      }
      if (mod && key === 'k' && state.dek) {
        event.preventDefault();
        if (state.focusMode) {
          state.focusMode = false;
          $('appShell').classList.remove('focus-mode');
        }
        $('searchInput').focus();
        return;
      }
      if (mod && !event.shiftKey && document.activeElement === editorEl) {
        if (key === 'b') {
          event.preventDefault();
          applyFormatting('bold');
          return;
        }
        if (key === 'i') {
          event.preventDefault();
          applyFormatting('italic');
          return;
        }
        if (key === 'u') {
          event.preventDefault();
          applyFormatting('underline');
          return;
        }
      }
      if (!mod && !event.altKey && key === 'n' && state.dek) {
        const active = document.activeElement;
        if (!active?.isContentEditable && !['INPUT', 'TEXTAREA', 'SELECT'].includes(active?.tagName)) {
          event.preventDefault();
          createNote();
        }
      }
      if (event.key === 'Escape' && state.dek) {
        if (state.focusMode) {
          state.focusMode = false;
          $('appShell').classList.remove('focus-mode');
          $('focusModeLabel').textContent = t('focusMode');
        } else if (window.matchMedia('(max-width: 860px)').matches) {
          $('appShell').classList.remove('note-open');
        }
      }
    });

    window.addEventListener('offline', () => showToast(t('offlineNotice')));
    window.addEventListener('online', () => showToast(t('onlineNotice')));

    if (syncChannel) {
      syncChannel.addEventListener('message', (event) => {
        if (event.data?.type === 'LOCK_ALL' && state.dek) {
          lockApp({ broadcast: false });
        }
      });
    }
    window.addEventListener('storage', (event) => {
      if (event.key === 'yn:theme' && event.newValue) setTheme(event.newValue);
      if (event.key === 'yn:language' && event.newValue && I18N[event.newValue]) setLanguage(event.newValue);
    });

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      state.installPrompt = event;
      $('installButton').hidden = false;
    });
    $('installButton').addEventListener('click', async () => {
      if (!state.installPrompt) {
        showToast(t('installHelp'));
        return;
      }
      state.installPrompt.prompt();
      await state.installPrompt.userChoice;
      state.installPrompt = null;
      $('installButton').hidden = true;
    });
  }

  async function init() {
    setTheme(state.theme);
    bindEvents();

    try {
      if (!window.isSecureContext || !crypto?.subtle) {
        throw new Error('Secure context (HTTPS or localhost) required for Web Crypto API.');
      }
      state.db = await openDatabase();
      state.header = await dbGet(META_STORE, 'vault-header');
      if (!state.header) {
        state.legacyRecord = await checkLegacyDatabase();
      }
      setLanguage(state.language);
      showAuth();
    } catch (error) {
      $('authTitle').textContent = 'Secure browser context required';
      $('authDescription').textContent =
        'Open Your Note via HTTPS (GitHub Pages), the desktop app, or http://localhost so Web Crypto AES-256-GCM and IndexedDB are active.';
      $('authForm').hidden = true;
      $('authMessage').textContent = error.message;
      console.error('Your Note initialization error:', error);
    }

    if ('serviceWorker' in navigator && window.isSecureContext && !window.__TAURI_INTERNALS__) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }
  }

  init();
})();

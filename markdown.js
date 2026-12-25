'use strict';

/**
 * Your Note — Zero-XSS Live WYSIWYG Rich-Text & Checklist Engine
 * Author: Simanto
 * License: MIT
 */

window.YN_EDITOR = (() => {
  const ALLOWED_TAGS = new Set([
    'P', 'DIV', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL',
    'MARK', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'HR', 'SPAN'
  ]);

  function isTransparentColor(val) {
    if (!val) return true;
    const clean = val.replace(/\s+/g, '').toLowerCase();
    return clean === 'transparent' || clean === 'rgba(0,0,0,0)' || clean === 'initial' || clean === 'inherit';
  }

  function serializeDomToTree(root) {
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const cleanVal = (node.nodeValue || '').replace(/\u200B/g, '');
        return cleanVal ? { t: '#text', v: cleanVal } : null;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;

      let tag = node.tagName.toUpperCase();
      if (tag === 'INPUT' && node.type === 'checkbox') {
        return { t: 'CHECKBOX', c: Boolean(node.checked) };
      }

      // Normalize Safari inline CSS styles into semantic tags
      const st = node.style;
      if (tag === 'SPAN' && st) {
        if (!isTransparentColor(st.backgroundColor)) tag = 'MARK';
        else if (st.fontWeight === 'bold' || Number(st.fontWeight) >= 600) tag = 'B';
        else if (st.fontStyle === 'italic') tag = 'I';
        else if ((st.textDecoration || st.webkitTextDecorationsInEffect || '').includes('underline')) tag = 'U';
        else if ((st.textDecoration || st.webkitTextDecorationsInEffect || '').includes('line-through')) tag = 'S';
      }

      if (!ALLOWED_TAGS.has(tag)) {
        const fragChildren = [];
        for (const child of node.childNodes) {
          const res = walk(child);
          if (res) fragChildren.push(res);
        }
        return fragChildren.length ? { t: 'SPAN', k: fragChildren } : null;
      }

      const item = { t: tag === 'STRIKE' || tag === 'DEL' ? 'S' : tag };
      if (node.classList.contains('yn-check-row')) {
        item.role = 'check-row';
        const cb = node.querySelector('input[type="checkbox"]');
        if (cb?.checked || node.classList.contains('is-checked')) item.done = true;
      } else if (node.classList.contains('yn-check-text')) {
        item.role = 'check-text';
      } else if (node.classList.contains('md-highlight') || tag === 'MARK') {
        item.t = 'MARK';
      }

      const kids = [];
      for (const child of node.childNodes) {
        const res = walk(child);
        if (res) kids.push(res);
      }
      if (kids.length) item.k = kids;
      return item;
    }

    const out = [];
    for (const child of root.childNodes) {
      const nodeObj = walk(child);
      if (nodeObj) out.push(nodeObj);
    }
    return out;
  }

  function renderTreeToDom(container, tree, onMutation) {
    container.replaceChildren();
    if (!Array.isArray(tree) || !tree.length) return;

    function build(item) {
      if (!item || typeof item !== 'object') return null;
      if (item.t === '#text') {
        return document.createTextNode(typeof item.v === 'string' ? item.v : '');
      }
      if (item.t === 'CHECKBOX') {
        return createCheckboxInput(Boolean(item.c), onMutation);
      }
      if (!ALLOWED_TAGS.has(item.t)) return null;

      const el = document.createElement(item.t.toLowerCase());
      if (!['BR', 'HR'].includes(item.t)) {
        el.setAttribute('dir', 'auto');
      }

      if (item.role === 'check-row') {
        el.className = `yn-check-row${item.done ? ' is-checked' : ''}`;
      } else if (item.role === 'check-text') {
        el.className = 'yn-check-text';
      } else if (item.t === 'MARK') {
        el.className = 'md-highlight';
      }

      if (Array.isArray(item.k)) {
        for (const childItem of item.k) {
          const childNode = build(childItem);
          if (childNode) el.append(childNode);
        }
      }
      return el;
    }

    for (const rootItem of tree) {
      const node = build(rootItem);
      if (node) container.append(node);
    }
  }

  function createCheckboxInput(checked, onMutation) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'yn-checkbox';
    input.checked = checked;
    input.setAttribute('contenteditable', 'false');
    input.addEventListener('change', () => {
      const row = input.closest('.yn-check-row');
      if (row) row.classList.toggle('is-checked', input.checked);
      if (typeof onMutation === 'function') onMutation();
    });
    return input;
  }

  function renderPlainTextToDom(container, plainText, onMutation) {
    container.replaceChildren();
    if (!plainText || !plainText.trim()) return;

    const INLINE_RE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|==[^=\n]+==|~~[^~\n]+~~)/g;

    function appendInline(parent, line) {
      let last = 0;
      INLINE_RE.lastIndex = 0;
      let m;
      while ((m = INLINE_RE.exec(line)) !== null) {
        if (m.index > last) parent.append(document.createTextNode(line.slice(last, m.index)));
        const tok = m[0];
        let el;
        if (tok.startsWith('**')) {
          el = document.createElement('b');
          el.textContent = tok.slice(2, -2);
        } else if (tok.startsWith('*')) {
          el = document.createElement('i');
          el.textContent = tok.slice(1, -1);
        } else if (tok.startsWith('==')) {
          el = document.createElement('mark');
          el.className = 'md-highlight';
          el.textContent = tok.slice(2, -2);
        } else if (tok.startsWith('~~')) {
          el = document.createElement('s');
          el.textContent = tok.slice(2, -2);
        } else if (tok.startsWith('`')) {
          el = document.createElement('code');
          el.textContent = tok.slice(1, -1);
        } else {
          el = document.createTextNode(tok);
        }
        parent.append(el);
        last = INLINE_RE.lastIndex;
      }
      if (last < line.length) parent.append(document.createTextNode(line.slice(last)));
    }

    const lines = plainText.replace(/\r\n/g, '\n').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      const taskMatch = /^[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(trimmed);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        container.append(createChecklistRow(taskMatch[2], checked, onMutation));
        continue;
      }
      const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        const h = document.createElement(`h${hMatch[1].length}`);
        h.setAttribute('dir', 'auto');
        appendInline(h, hMatch[2]);
        container.append(h);
        continue;
      }
      const div = document.createElement('div');
      div.setAttribute('dir', 'auto');
      if (!line) {
        div.append(document.createElement('br'));
      } else {
        appendInline(div, line);
      }
      container.append(div);
    }
  }

  function createChecklistRow(initialText = '', checked = false, onMutation = null) {
    const row = document.createElement('div');
    row.className = `yn-check-row${checked ? ' is-checked' : ''}`;
    row.setAttribute('dir', 'auto');
    const cb = createCheckboxInput(checked, onMutation);
    const span = document.createElement('span');
    span.className = 'yn-check-text';
    span.setAttribute('dir', 'auto');
    if (initialText) {
      span.append(document.createTextNode(initialText));
    } else {
      span.append(document.createTextNode('\u200B'));
    }
    row.append(cb, span);
    return row;
  }

  function extractPlainText(root) {
    const lines = [];
    for (const child of root.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const v = (child.nodeValue || '').replace(/\u200B/g, '');
        if (v) lines.push(v);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toUpperCase();
      if (child.classList.contains('yn-check-row')) {
        const cb = child.querySelector('input[type="checkbox"]');
        const txt = (child.textContent || '').replace(/\u200B/g, '').replace(/\n/g, ' ').trim();
        lines.push(`- [${cb?.checked ? 'x' : ' '}] ${txt}`);
      } else if (tag === 'H1') {
        lines.push(`# ${(child.textContent || '').replace(/\u200B/g, '').trim()}`);
      } else if (tag === 'H2') {
        lines.push(`## ${(child.textContent || '').replace(/\u200B/g, '').trim()}`);
      } else if (tag === 'H3') {
        lines.push(`### ${(child.textContent || '').replace(/\u200B/g, '').trim()}`);
      } else if (tag === 'UL') {
        for (const li of child.querySelectorAll(':scope > li')) {
          lines.push(`- ${(li.textContent || '').replace(/\u200B/g, '').trim()}`);
        }
      } else if (tag === 'OL') {
        let idx = 1;
        for (const li of child.querySelectorAll(':scope > li')) {
          lines.push(`${idx++}. ${(li.textContent || '').replace(/\u200B/g, '').trim()}`);
        }
      } else if (tag === 'BLOCKQUOTE') {
        lines.push(`> ${(child.textContent || '').replace(/\u200B/g, '').trim()}`);
      } else if (tag === 'HR') {
        lines.push('---');
      } else {
        lines.push((child.innerText ?? child.textContent ?? '').replace(/\u200B/g, ''));
      }
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function ensureSelectionInside(editorEl) {
    try { document.execCommand('styleWithCSS', false, false); } catch { /* Ignore */ }
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorEl.contains(sel.anchorNode)) {
      return sel;
    }
    editorEl.focus();
    if (!editorEl.firstChild) {
      const line = document.createElement('div');
      line.setAttribute('dir', 'auto');
      line.append(document.createElement('br'));
      editorEl.append(line);
    }
    const range = document.createRange();
    const target = editorEl.lastChild;
    if (target && target.nodeType === Node.ELEMENT_NODE && target.firstChild?.nodeName === 'BR') {
      range.setStart(target, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(editorEl);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    return sel;
  }

  const FORMAT_TAG_ALIASES = {
    B: ['B', 'STRONG'],
    I: ['I', 'EM'],
    U: ['U'],
    S: ['S', 'STRIKE', 'DEL'],
    MARK: ['MARK']
  };

  function findFormatAncestor(node, editorEl, canonicalTag) {
    const aliases = FORMAT_TAG_ALIASES[canonicalTag] || [canonicalTag];
    let cur = node;
    while (cur && cur !== editorEl) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const tg = cur.tagName.toUpperCase();
        if (aliases.includes(tg)) return cur;
        if (canonicalTag === 'MARK' && !isTransparentColor(cur.style?.backgroundColor)) return cur;
        if (canonicalTag === 'B' && (cur.style?.fontWeight === 'bold' || Number(cur.style?.fontWeight) >= 600)) return cur;
        if (canonicalTag === 'I' && cur.style?.fontStyle === 'italic') return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  /**
   * Reliable cross-browser (Safari WebKit + IME + Chromium + Firefox) inline style toggle.
   * For collapsed carets, uses real DOM tags (<b>, <i>, <u>, <s>, <mark>) anchored with \u200B
   * so Safari never drops pending typing styles during clicks or Bangla/CJK IME composition.
   */
  function toggleInlineStyle(editorEl, canonicalTag) {
    const sel = ensureSelectionInside(editorEl);
    if (!sel || !sel.rangeCount) return false;

    const cmdMap = { B: 'bold', I: 'italic', U: 'underline', S: 'strikeThrough' };

    // Case 1: User highlighted a range of existing text
    if (!sel.isCollapsed) {
      if (canonicalTag === 'MARK') {
        const already = Boolean(findFormatAncestor(sel.anchorNode, editorEl, 'MARK'));
        const cmd = document.queryCommandSupported?.('hiliteColor') ? 'hiliteColor' : 'backColor';
        document.execCommand(cmd, false, already ? 'transparent' : 'rgba(250, 208, 72, 0.45)');
        return !already;
      }
      document.execCommand(cmdMap[canonicalTag], false, null);
      return Boolean(findFormatAncestor(sel.anchorNode, editorEl, canonicalTag) || document.queryCommandState(cmdMap[canonicalTag]));
    }

    // Case 2: Collapsed caret (user clicked B/I/U/S/Highlight before typing, or mid-typing to toggle)
    const activeAncestor = findFormatAncestor(sel.anchorNode, editorEl, canonicalTag);

    if (!activeAncestor) {
      // Turn format ON: insert real <tag>\u200B</tag> at caret and place caret inside it
      const el = document.createElement(canonicalTag.toLowerCase());
      if (canonicalTag === 'MARK') el.className = 'md-highlight';
      const zws = document.createTextNode('\u200B');
      el.append(zws);

      const range = sel.getRangeAt(0);
      // Remove placeholder <br> if inserting at start of an empty line
      const container = range.startContainer;
      if (container.nodeType === Node.ELEMENT_NODE && container.childNodes.length === 1 && container.firstChild.nodeName === 'BR') {
        container.firstChild.remove();
      }
      range.insertNode(el);

      const nextRange = document.createRange();
      nextRange.setStart(zws, 1);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      return true;
    }

    // Turn format OFF: if the active format element has no real text yet, unwrap/remove it;
    // otherwise step outside activeAncestor while preserving any other active inline styles!
    const cleanText = (activeAncestor.textContent || '').replace(/\u200B/g, '');
    if (!cleanText) {
      const parent = activeAncestor.parentNode;
      const anchorZws = document.createTextNode('\u200B');
      activeAncestor.replaceWith(anchorZws);
      if (parent) {
        const nextRange = document.createRange();
        nextRange.setStart(anchorZws, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(anchorZws.parentNode ? nextRange : rangeFallback(editorEl));
      }
      return false;
    }

    // Collect any other active inline formats on the current caret so turning off Bold keeps Italic if both were active
    const keepTags = ['B', 'I', 'U', 'S', 'MARK'].filter(
      (t) => t !== canonicalTag && Boolean(findFormatAncestor(sel.anchorNode, editorEl, t))
    );

    // Climb to outermost inline format element inside the current block so we insert cleanly after it
    let topInline = activeAncestor;
    while (
      topInline.parentNode &&
      topInline.parentNode !== editorEl &&
      ['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'MARK', 'SPAN'].includes(topInline.parentNode.tagName) &&
      !topInline.parentNode.classList.contains('yn-check-text')
    ) {
      topInline = topInline.parentNode;
    }

    // Split trailing content if caret was in the middle of a formatted word, or place caret right after topInline
    const caretRange = sel.getRangeAt(0);
    const tailCheck = document.createRange();
    tailCheck.setStart(caretRange.endContainer, caretRange.endOffset);
    tailCheck.setEndAfter(topInline);
    const trailingFrag = tailCheck.extractContents();
    const hasTrailingText = (trailingFrag.textContent || '').replace(/\u200B/g, '').length > 0;

    const zwsOut = document.createTextNode('\u200B');
    let insertionRoot = zwsOut;
    let deepest = null;
    for (const kt of keepTags) {
      const wrap = document.createElement(kt.toLowerCase());
      if (kt === 'MARK') wrap.className = 'md-highlight';
      if (!deepest) {
        wrap.append(zwsOut);
        insertionRoot = wrap;
        deepest = wrap;
      } else {
        wrap.append(insertionRoot);
        insertionRoot = wrap;
      }
    }

    if (hasTrailingText) {
      topInline.after(trailingFrag);
    }
    topInline.after(insertionRoot);

    const outRange = document.createRange();
    outRange.setStart(zwsOut, 1);
    outRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(outRange);
    return false;
  }

  function rangeFallback(editorEl) {
    const r = document.createRange();
    r.selectNodeContents(editorEl);
    r.collapse(false);
    return r;
  }

  /**
   * If the editor has no visible text yet, but already contains an active empty format carrier
   * (e.g. user clicked Bold first, then clicked on the blank paper!), keeps the caret inside that carrier.
   */
  function preserveEmptyCarrierCaret(editorEl) {
    const visible = (editorEl.textContent || '').replace(/\u200B/g, '').trim();
    if (visible.length > 0) return;
    const carriers = editorEl.querySelectorAll('b, strong, i, em, u, s, mark');
    if (!carriers.length) return;
    const deepest = carriers[carriers.length - 1];
    if (!deepest.firstChild) {
      deepest.append(document.createTextNode('\u200B'));
    }
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(deepest);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function handleSafePaste(event, editorEl, onMutation) {
    const hasMediaFiles = Array.from(event.clipboardData?.files || []).some(
      (f) => f.type.startsWith('image/') || f.type.startsWith('audio/')
    );
    if (hasMediaFiles) return;

    event.preventDefault();
    const plain = event.clipboardData?.getData('text/plain') || '';
    if (!plain) return;
    ensureSelectionInside(editorEl);
    document.execCommand('insertText', false, plain);
    if (typeof onMutation === 'function') onMutation();
  }

  return Object.freeze({
    serializeDomToTree,
    renderTreeToDom,
    renderPlainTextToDom,
    createChecklistRow,
    extractPlainText,
    ensureSelectionInside,
    findFormatAncestor,
    toggleInlineStyle,
    preserveEmptyCarrierCaret,
    handleSafePaste
  });
})();

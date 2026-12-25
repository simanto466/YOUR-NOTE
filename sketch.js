'use strict';

/**
 * Your Note — GoodNotes-Inspired Encrypted Vector Ink & Sketch Engine
 *
 * Stores strokes as normalized compact vector coordinates [x, y, pressure]
 * so drawings scale crisply at any Retina DPI, adapt seamlessly across themes,
 * occupy only a few kilobytes, and are encrypted inside the note's AES-256-GCM payload.
 */

window.YN_SKETCH = (() => {
  const MAX_STROKES = 1200;

  function createSketchPad({ canvas, onChange }) {
    const ctx = canvas.getContext('2d');
    let strokes = [];
    let redoStack = [];
    let activeStroke = null;
    let isDrawing = false;
    let tool = 'pen'; // 'pen' | 'highlighter' | 'eraser'
    let color = 'ink'; // 'ink' | 'cobalt' | 'crimson' | 'emerald' | 'amber'
    let size = 2.6;
    let logicalWidth = 760;
    let logicalHeight = 320;

    const COLOR_MAP = {
      light: {
        ink: '#1e242b',
        cobalt: '#2458c6',
        crimson: '#c93545',
        emerald: '#1e7e5a',
        amber: '#c47612'
      },
      dark: {
        ink: '#ece8df',
        cobalt: '#6ea1ff',
        crimson: '#ff707f',
        emerald: '#56d1a0',
        amber: '#f5b349'
      }
    };

    function resolveColor(colorKey) {
      const isDark = document.body.dataset.theme === 'dark';
      const palette = isDark ? COLOR_MAP.dark : COLOR_MAP.light;
      return palette[colorKey] || colorKey || palette.ink;
    }

    function resize() {
      const rect = canvas.parentElement?.getBoundingClientRect();
      const width = rect && rect.width > 80 ? Math.floor(rect.width) : 720;
      const height = logicalHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      logicalWidth = width;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      redraw();
    }

    function drawSingleStroke(stroke) {
      const pts = stroke.points;
      if (!pts || !pts.length) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (stroke.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
        ctx.lineWidth = stroke.size * 5;
      } else if (stroke.tool === 'highlighter') {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.30;
        ctx.strokeStyle = resolveColor(stroke.color);
        ctx.lineWidth = stroke.size * 5.2;
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = resolveColor(stroke.color);
        ctx.lineWidth = stroke.size;
      }

      const denormX = (nx) => nx * logicalWidth;
      const denormY = (ny) => ny * logicalHeight;

      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(denormX(pts[0][0]), denormY(pts[0][1]), ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        ctx.restore();
        return;
      }

      ctx.beginPath();
      ctx.moveTo(denormX(pts[0][0]), denormY(pts[0][1]));
      for (let i = 1; i < pts.length - 1; i++) {
        const x1 = denormX(pts[i][0]);
        const y1 = denormY(pts[i][1]);
        const x2 = denormX(pts[i + 1][0]);
        const y2 = denormY(pts[i + 1][1]);
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        ctx.quadraticCurveTo(x1, y1, midX, midY);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(denormX(last[0]), denormY(last[1]));
      ctx.stroke();
      ctx.restore();
    }

    function redraw() {
      ctx.clearRect(0, 0, logicalWidth, logicalHeight);
      for (const stroke of strokes) {
        drawSingleStroke(stroke);
      }
      if (activeStroke) {
        drawSingleStroke(activeStroke);
      }
    }

    function pointerCoords(event) {
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(rect.width, 1)));
      const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(rect.height, 1)));
      return [Number(x.toFixed(4)), Number(y.toFixed(4))];
    }

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      isDrawing = true;
      activeStroke = {
        tool,
        color,
        size,
        points: [pointerCoords(event)]
      };
      redraw();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (!isDrawing || !activeStroke) return;
      event.preventDefault();
      const pt = pointerCoords(event);
      const prev = activeStroke.points[activeStroke.points.length - 1];
      const dx = pt[0] - prev[0];
      const dy = pt[1] - prev[1];
      if (dx * dx + dy * dy > 0.000004) {
        activeStroke.points.push(pt);
        redraw();
      }
    });

    function finishStroke(event) {
      if (!isDrawing || !activeStroke) return;
      isDrawing = false;
      try {
        if (event && canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      } catch { /* Pointer capture already released */ }
      if (strokes.length >= MAX_STROKES) strokes.shift();
      strokes.push(activeStroke);
      activeStroke = null;
      redoStack = [];
      redraw();
      if (typeof onChange === 'function') onChange(getStrokes());
    }

    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);

    function setStrokes(nextStrokes) {
      strokes = Array.isArray(nextStrokes)
        ? nextStrokes.slice(0, MAX_STROKES).map((s) => ({
            tool: ['pen', 'highlighter', 'eraser'].includes(s.tool) ? s.tool : 'pen',
            color: typeof s.color === 'string' ? s.color.slice(0, 16) : 'ink',
            size: Number.isFinite(s.size) ? Math.max(1, Math.min(12, s.size)) : 2.6,
            points: Array.isArray(s.points)
              ? s.points
                  .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
                  .map((p) => [Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1]))])
              : []
          }))
        : [];
      redoStack = [];
      activeStroke = null;
      redraw();
    }

    function getStrokes() {
      return strokes.map((s) => ({
        tool: s.tool,
        color: s.color,
        size: s.size,
        points: s.points.map((p) => [p[0], p[1]])
      }));
    }

    function undo() {
      if (!strokes.length) return;
      redoStack.push(strokes.pop());
      redraw();
      if (typeof onChange === 'function') onChange(getStrokes());
    }

    function redo() {
      if (!redoStack.length) return;
      strokes.push(redoStack.pop());
      redraw();
      if (typeof onChange === 'function') onChange(getStrokes());
    }

    function clear() {
      if (!strokes.length) return;
      strokes = [];
      redoStack = [];
      redraw();
      if (typeof onChange === 'function') onChange(getStrokes());
    }

    function setTool(nextTool) {
      if (['pen', 'highlighter', 'eraser'].includes(nextTool)) tool = nextTool;
    }

    function setColor(nextColor) {
      color = nextColor;
      if (tool === 'eraser') tool = 'pen';
    }

    function setSize(nextSize) {
      size = Math.max(1.5, Math.min(8, Number(nextSize) || 2.6));
    }

    return {
      resize,
      redraw,
      setStrokes,
      getStrokes,
      undo,
      redo,
      clear,
      setTool,
      setColor,
      setSize,
      hasStrokes: () => strokes.length > 0
    };
  }

  return Object.freeze({ createSketchPad });
})();

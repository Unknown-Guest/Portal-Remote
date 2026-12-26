// Mouse, keyboard and touch on this device, turned into messages for the PC.
function control({ stage, video, still, typing, send, options }) {
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const view = { zoom: 1, x: 0, y: 0 };
  const latched = new Set();
  let onLatch = () => {}, onState = () => {};
  // Buttons on this screen that are keeping a mouse button on the PC held down.
  const held = new Map();

  // Where a point on this screen falls on the PC's screen, from 0 to 1. The picture has black bars around it.
  function at(clientX, clientY) {
    // The lock screen arrives as still pictures, shown in place of the video.
    const shown = still && !still.hidden ? still : video;
    const r = shown.getBoundingClientRect();
    const vw = shown.videoWidth || shown.naturalWidth || 16, vh = shown.videoHeight || shown.naturalHeight || 9;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale, h = vh * scale;
    return { x: clamp((clientX - r.left - (r.width - w) / 2) / w, 0, 1), y: clamp((clientY - r.top - (r.height - h) / 2) / h, 0, 1) };
  }
  const click = (b, point) => { send({ t: 'md', b, ...point }); send({ t: 'mu', b }); };

  // --- mouse ---
  let move = null, last = 0, timer = 0;
  // Sent straight away, and no more than 250 times a second.
  const flush = () => { timer = 0; last = performance.now(); if (move) send({ t: 'mm', ...move }); move = null; };
  const locked = () => document.pointerLockElement === stage;
  stage.addEventListener('mousemove', (e) => {
    if (locked()) return send({ t: 'mr', dx: e.movementX, dy: e.movementY });
    move = at(e.clientX, e.clientY);
    if (performance.now() - last >= 4) { clearTimeout(timer); flush(); }
    else timer ||= setTimeout(flush, 4);
    return undefined;
  });
  stage.addEventListener('mousedown', (e) => {
    e.preventDefault();
    typing.blur();
    if (options.game && !locked()) {
      try { stage.requestPointerLock({ unadjustedMovement: true })?.catch(() => stage.requestPointerLock()); } catch { stage.requestPointerLock(); }
      return;
    }
    clearTimeout(timer);
    timer = 0;
    move = null;
    send({ t: 'md', b: e.button, ...(locked() ? {} : at(e.clientX, e.clientY)) });
  });
  // Let go anywhere, even outside the picture. The PC ignores a release for a button it is not holding.
  window.addEventListener('mouseup', (e) => {
    if (e.button > 2) e.preventDefault();
    send({ t: 'mu', b: e.button });
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1.2;
    send({ t: 'wh', dx: e.deltaX * unit, dy: e.deltaY * unit });
  }, { passive: false });

  // --- the mouse buttons on this screen ---
  const holding = (b) => [...held.values()].includes(b);
  const down = (b, source) => {
    if (!holding(b)) send({ t: 'md', b });
    held.set(source, b);
    onState();
  };
  const up = (b, source) => {
    if (!held.delete(source)) return;
    if (!holding(b)) send({ t: 'mu', b });
    onState();
  };

  // --- touch ---
  let g = null, lastTap = null;
  // Only the fingers on the picture: one may be resting on a button at the same time.
  const fingers = (list) => [...list].filter((t) => stage.contains(t.target));
  const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const middle = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
  function paint() {
    const r = stage.getBoundingClientRect();
    view.x = clamp(view.x, r.width * (1 - view.zoom), 0);
    view.y = clamp(view.y, r.height * (1 - view.zoom), 0);
    const transform = view.zoom > 1 ? `translate(${view.x}px,${view.y}px) scale(${view.zoom})` : '';
    video.style.transform = transform;
    if (still) still.style.transform = transform;
    onState();
  }
  // Turning the phone changes the room there is; the zoom stays.
  window.addEventListener('resize', () => { if (view.zoom > 1 && stage.offsetParent) paint(); });
  const drop = () => { if (g?.dragging) send({ t: 'mu', b: 0 }); if (g) g.dragging = false; };

  stage.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const t = fingers(e.touches);
    if (!g) {
      const now = performance.now();
      g = { x: t[0].clientX, y: t[0].clientY, lx: t[0].clientX, ly: t[0].clientY, start: now, fingers: 1, moved: false, dragging: false, done: false };
      // In trackpad mode, a tap followed straight away by a touch and a slide drags.
      g.canDrag = options.trackpad && lastTap && now - lastTap.time < 300;
      g.hold = setTimeout(() => {
        if (!g || g.moved || g.fingers > 1) return;
        g.done = true;
        if (held.size) return;
        click(2, options.trackpad ? {} : at(g.x, g.y));
        navigator.vibrate?.(30);
      }, 550);
      return;
    }
    clearTimeout(g.hold);
    drop();
    g.fingers = Math.max(g.fingers, t.length);
    if (t.length === 2) Object.assign(g, { span: spread(t), from: spread(t), mid: middle(t), midFrom: middle(t), kind: null });
  }, { passive: false });

  stage.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (!g || g.done) return;
    const t = fingers(e.touches);
    if (g.fingers > 1) {
      if (t.length < 2) return;
      const span = spread(t), mid = middle(t);
      if (!g.kind) {
        if (Math.abs(span - g.from) > 24) g.kind = 'zoom';
        // Zoomed in, two fingers move the view; otherwise they scroll the PC.
        else if (Math.hypot(mid.x - g.midFrom.x, mid.y - g.midFrom.y) > 10) g.kind = view.zoom > 1 ? 'pan' : 'scroll';
        if (g.kind) g.moved = true;
      }
      if (g.kind === 'scroll') send({ t: 'wh', dx: (g.mid.x - mid.x) * 4, dy: (g.mid.y - mid.y) * 4 });
      if (g.kind === 'pan') {
        view.x += mid.x - g.mid.x;
        view.y += mid.y - g.mid.y;
        paint();
      }
      if (g.kind === 'zoom') {
        const r = stage.getBoundingClientRect();
        const zoom = clamp(view.zoom * (span / g.span), 1, 5);
        const px = mid.x - r.left, py = mid.y - r.top, k = zoom / view.zoom;
        view.x = px - (g.mid.x - r.left - view.x) * k;
        view.y = py - (g.mid.y - r.top - view.y) * k;
        view.zoom = zoom;
        paint();
      }
      Object.assign(g, { span, mid });
      return;
    }
    const p = t[0];
    if (!g.moved && Math.hypot(p.clientX - g.x, p.clientY - g.y) < 8) return;
    if (!g.moved) {
      g.moved = true;
      clearTimeout(g.hold);
      if (held.size) { /* already held by a button */ }
      else if (!options.trackpad) { g.dragging = true; send({ t: 'md', b: 0, ...at(g.x, g.y) }); }
      else if (g.canDrag) { g.dragging = true; send({ t: 'md', b: 0 }); }
    }
    if (options.trackpad) send({ t: 'mr', dx: (p.clientX - g.lx) * 1.8, dy: (p.clientY - g.ly) * 1.8 });
    else send({ t: 'mm', ...at(p.clientX, p.clientY) });
    Object.assign(g, { lx: p.clientX, ly: p.clientY });
  }, { passive: false });

  function lift(e) {
    e.preventDefault();
    if (!g || fingers(e.touches).length) return;
    clearTimeout(g.hold);
    const now = performance.now();
    if (e.type === 'touchend' && !g.moved && !g.done && now - g.start < 550 && held.size) {
      // A click here would let go of the button, so only the pointer moves.
      if (!options.trackpad) send({ t: 'mm', ...at(g.x, g.y) });
    } else if (e.type === 'touchend' && !g.moved && !g.done && now - g.start < 550) {
      if (g.fingers === 2) click(2, options.trackpad ? {} : at(g.x, g.y));
      else if (g.fingers === 1) {
        // A second tap close to the first lands on the same spot, so Windows sees a double click.
        const again = lastTap && now - lastTap.time < 450 && Math.hypot(g.x - lastTap.x, g.y - lastTap.y) < 30;
        const spot = again ? lastTap : { x: g.x, y: g.y };
        click(0, options.trackpad ? {} : at(spot.x, spot.y));
        lastTap = { x: spot.x, y: spot.y, time: now };
      }
    }
    drop();
    g = null;
  }
  stage.addEventListener('touchend', lift, { passive: false });
  stage.addEventListener('touchcancel', lift, { passive: false });

  // --- keyboard ---
  function unlatch() {
    for (const code of latched) send({ t: 'ku', code });
    latched.clear();
    onLatch();
  }
  function press(code) {
    send({ t: 'kd', code });
    send({ t: 'ku', code });
    unlatch();
  }
  function latch(code) {
    if (latched.has(code)) { latched.delete(code); send({ t: 'ku', code }); }
    else { latched.add(code); send({ t: 'kd', code }); }
    onLatch();
  }
  const physical = (e) => {
    // Typing in a box on this page stays on this page.
    if (!stage.offsetParent || e.target === typing || !e.code || e.target.matches?.('textarea, input')) return;
    e.preventDefault();
    send({ t: e.type === 'keydown' ? 'kd' : 'ku', code: e.code });
  };
  window.addEventListener('keydown', physical);
  window.addEventListener('keyup', physical);
  window.addEventListener('blur', () => { send({ t: 'release' }); latched.clear(); held.clear(); onLatch(); onState(); });

  // On-screen keyboards do not say which key was pressed, so the typed text is compared instead.
  const PAD = '        ';
  let before = PAD, composing = false;
  const reset = () => { typing.value = before = PAD; typing.setSelectionRange(PAD.length, PAD.length); };
  reset();
  typing.addEventListener('input', () => {
    const now = typing.value;
    let same = 0;
    while (same < before.length && same < now.length && before[same] === now[same]) same++;
    for (let i = same; i < before.length; i++) { send({ t: 'kd', code: 'Backspace' }); send({ t: 'ku', code: 'Backspace' }); }
    const added = now.slice(same);
    before = now;
    if (latched.size && /^[a-z0-9 ]$/i.test(added)) press(added === ' ' ? 'Space' : /\d/.test(added) ? `Digit${added}` : `Key${added.toUpperCase()}`);
    else if (added) { send({ t: 'text', s: added }); unlatch(); }
    if (!composing && (now.length < 3 || now.length > 200)) reset();
  });
  typing.addEventListener('compositionstart', () => { composing = true; });
  typing.addEventListener('compositionend', () => { composing = false; });
  typing.addEventListener('focus', reset);

  const fit = () => { view.zoom = 1; view.x = view.y = 0; paint(); };
  return {
    press, latch, latched, down, up, held, fit,
    zoomed: () => view.zoom > 1,
    onLatch: (fn) => { onLatch = fn; },
    onState: (fn) => { onState = fn; },
    // Lets go of everything. The zoom is kept until Fit is pressed or another screen is chosen.
    release() {
      for (const b of new Set(held.values())) send({ t: 'mu', b });
      held.clear();
      for (const code of latched) send({ t: 'ku', code });
      latched.clear();
      onLatch();
      onState();
    },
  };
}

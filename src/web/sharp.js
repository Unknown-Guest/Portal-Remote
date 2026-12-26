// Lays the exact pictures of still parts of the PC's screen over the video.
function stills(canvas, resized, received, changed) {
  const draw = canvas.getContext('2d');
  // Pictures take a moment to decode, so everything is applied in the order it arrived.
  let queue = Promise.resolve(), era = 0;
  const next = (fn) => {
    const made = era;
    queue = queue.then(() => (made === era ? fn() : null)).catch(() => {});
  };
  function size(width, height) {
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    resized();
  }
  return {
    draw({ width, height, tiles }) {
      next(async () => {
        const pictures = await Promise.all(tiles.map(async ({ x, y, src }) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          return { x, y, image };
        }));
        size(width, height);
        for (const { x, y, image } of pictures) { draw.drawImage(image, x, y); changed([x, y, image.width, image.height]); }
        received();
      });
    },
    gone({ width, height, rects }) {
      next(() => { size(width, height); for (const r of rects) { draw.clearRect(...r); changed(r); } });
    },
    // The pointer is about to move here: make way at once instead of waiting to be told.
    point(p) {
      if (!p || !canvas.width) return;
      const near = [Math.round(p.x * canvas.width) - 48, Math.round(p.y * canvas.height) - 48, 144, 144];
      draw.clearRect(...near);
      changed(near);
    },
    reset() {
      era++;
      queue = Promise.resolve();
      size(0, 0);
      changed();
    },
  };
}

// Exact pictures of the still parts of a screen, cut from one lossless grab of it.

// Windows does not draw the pointer into such a grab, so the parts around it are left to the video.
const clearOf = ([x, y, w, h], p) => !p || x + w <= p.x - 48 || x >= p.x + 96 || y + h <= p.y - 48 || y >= p.y + 96;

function cut(image, rects, pointer) {
  const size = image.getSize();
  return rects.filter((r) => r.every(Number.isInteger) && r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= size.width && r[1] + r[3] <= size.height && clearOf(r, pointer))
    .map(([x, y, width, height]) => {
      const part = image.crop({ x, y, width, height });
      let type = 'png', data = part.toPNG();
      // Photographs make very large exact pictures; a near-exact one looks the same.
      if (data.length > width * height) { type = 'jpeg'; data = part.toJPEG(94); }
      return { x, y, src: `data:image/${type};base64,${data.toString('base64')}` };
    });
}

module.exports = { cut, clearOf };

// Enlarges the picture with sharper edges than a browser's own stretching, for a window or screen bigger than
// the PC's. It cannot add detail the PC never drew. The video and the exact pictures are drawn together.
function upscale(canvas, video, exact) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, desynchronized: true, powerPreference: 'high-performance' });
  if (!gl) return { wanted() {}, redraw() {} };
  const VERTEX = 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x+1.,1.-p.y)*.5;gl_Position=vec4(p,0.,1.);}';
  // Catmull-Rom resampling in nine reads, then sharpening that eases off where there is already contrast.
  const FRAGMENT = `precision highp float;varying vec2 uv;uniform sampler2D video,still;uniform vec2 size;uniform float covered;
vec3 at(vec2 c){vec4 s=texture2D(still,c)*covered;return texture2D(video,c).rgb*(1.-s.a)+s.rgb;}
vec3 cubic(vec2 c){vec2 pos=c*size,mid=floor(pos-.5)+.5,f=pos-mid;
vec2 a=f*(-.5+f*(1.-.5*f)),b=1.+f*f*(-2.5+1.5*f),d=f*(.5+f*(2.-1.5*f)),e=f*f*(-.5+.5*f),m=b+d;
vec2 p0=(mid-1.)/size,p3=(mid+2.)/size,p1=(mid+d/m)/size;
return (at(vec2(p0.x,p0.y))*a.x+at(vec2(p1.x,p0.y))*m.x+at(vec2(p3.x,p0.y))*e.x)*a.y
+(at(vec2(p0.x,p1.y))*a.x+at(vec2(p1.x,p1.y))*m.x+at(vec2(p3.x,p1.y))*e.x)*m.y
+(at(vec2(p0.x,p3.y))*a.x+at(vec2(p1.x,p3.y))*m.x+at(vec2(p3.x,p3.y))*e.x)*e.y;}
void main(){vec3 c=cubic(uv);vec2 t=.5/size;
vec3 n=at(uv-vec2(0.,t.y)),s=at(uv+vec2(0.,t.y)),w=at(uv-vec2(t.x,0.)),x=at(uv+vec2(t.x,0.));
vec3 low=min(c,min(min(n,s),min(w,x))),high=max(c,max(max(n,s),max(w,x)));
vec3 soft=(n+s+w+x)*.25;float amount=.9*(1.-.6*dot(high-low,vec3(.333)));
gl_FragColor=vec4(clamp(c+(c-soft)*amount,low,high),1.);}`;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return { wanted() {}, redraw() {} };
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const textures = ['video', 'still'].map((name, unit) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    return texture;
  });
  const sizeAt = gl.getUniformLocation(program, 'size'), coveredAt = gl.getUniformLocation(program, 'covered');
  let on = false, waiting = false, stale = true, soon = false;
  const load = (unit, source) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  };
  function paint() {
    if (!on || !video.videoWidth) return;
    const width = Math.max(video.videoWidth, exact.width), height = width === exact.width ? exact.height : video.videoHeight;
    // As many pixels as this screen actually shows of it, and no more than a 4K screen's.
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(box.width / width, box.height / height) * devicePixelRatio;
    const w = Math.min(3840, Math.round(width * scale)), h = Math.round((height * w) / width);
    if (w < 1 || h < 1) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    load(0, video);
    // Multiplied through by how solid each pixel is, so the edges of the exact parts do not turn dark.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (exact.width && stale) load(1, exact);
    stale = false;
    gl.uniform2f(sizeAt, width, height);
    gl.uniform1f(coveredAt, exact.width ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.dataset.drawn = `${w}x${h}`;
  }
  function next() {
    if (waiting || !on) return;
    waiting = true;
    video.requestVideoFrameCallback(() => { waiting = false; paint(); next(); });
  }
  return {
    wanted(yes) {
      if (on === yes) return;
      on = yes;
      stale = true;
      canvas.hidden = !yes;
      if (yes) { paint(); next(); }
    },
    // The exact pictures changed. Drawn once per screen refresh however often that happens, such as with every
    // movement of the mouse, so that drawing does not get in the way.
    redraw() {
      stale = true;
      if (!on || soon) return;
      soon = true;
      requestAnimationFrame(() => { soon = false; paint(); });
    },
  };
}

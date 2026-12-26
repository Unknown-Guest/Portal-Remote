// Enlarges the picture for a window or screen bigger than the PC's, keeping edges straight and crisp, which a
// browser's own stretching does not. It cannot add detail the PC never drew. This is the method of AMD's
// FidelityFX Super Resolution 1 (MIT licence): one pass that follows the direction of edges, one that sharpens.
function upscale(canvas, video, exact) {
  const nothing = { wanted() {}, redraw() {} };
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, desynchronized: true, powerPreference: 'high-performance' });
  if (!gl) return nothing;
  const VERTEX = 'attribute vec2 p;uniform float flip;varying vec2 uv;void main(){uv=vec2(p.x+1.,1.+p.y*flip)*.5;gl_Position=vec4(p,0.,1.);}';
  const HEAD = 'precision highp float;varying vec2 uv;uniform sampler2D src;uniform vec2 size;';
  // The video with the exact pictures laid over it, at the PC's own size.
  const JOIN = `${HEAD}uniform sampler2D still;uniform float covered;
void main(){vec4 s=texture2D(still,uv)*covered;gl_FragColor=vec4(texture2D(src,uv).rgb*(1.-s.a)+s.rgb,1.);}`;
  const EDGES = `${HEAD}
float luma(vec3 c){return c.g+.5*(c.r+c.b);}
void set(inout vec2 dir,inout float len,float w,float a,float b,float c,float d,float e){
  float dx=d-b,dy=e-a;
  float lx=clamp(abs(dx)/max(max(abs(d-c),abs(c-b)),1e-5),0.,1.),ly=clamp(abs(dy)/max(max(abs(e-c),abs(c-a)),1e-5),0.,1.);
  dir+=vec2(dx,dy)*w;len+=(lx*lx+ly*ly)*w;
}
void tap(inout vec3 sum,inout float total,vec2 off,vec2 dir,vec2 stretch,float lobe,float clip,vec3 c){
  vec2 v=vec2(dot(off,dir),dot(off,vec2(-dir.y,dir.x)))*stretch;
  float d=min(dot(v,v),clip),b=.4*d-1.,a=lobe*d-1.;
  float w=(1.5625*b*b-.5625)*a*a;
  sum+=c*w;total+=w;
}
void main(){
  vec2 pos=uv*size-.5,fp=floor(pos),f=pos-fp;
#define AT(x,y) texture2D(src,(fp+vec2(x,y)+.5)/size).rgb
  vec3 b=AT(0.,-1.),c=AT(1.,-1.),e=AT(-1.,0.),F=AT(0.,0.),g=AT(1.,0.),h=AT(2.,0.);
  vec3 i=AT(-1.,1.),j=AT(0.,1.),k=AT(1.,1.),l=AT(2.,1.),n=AT(0.,2.),o=AT(1.,2.);
  float bL=luma(b),cL=luma(c),eL=luma(e),fL=luma(F),gL=luma(g),hL=luma(h),iL=luma(i),jL=luma(j),kL=luma(k),lL=luma(l),nL=luma(n),oL=luma(o);
  vec2 dir=vec2(0.);float len=0.;
  set(dir,len,(1.-f.x)*(1.-f.y),bL,eL,fL,gL,jL);
  set(dir,len,f.x*(1.-f.y),cL,fL,gL,hL,kL);
  set(dir,len,(1.-f.x)*f.y,fL,iL,jL,kL,nL);
  set(dir,len,f.x*f.y,gL,jL,kL,lL,oL);
  float r=dot(dir,dir);
  dir=r<1./32768.?vec2(1.,0.):dir*inversesqrt(r);
  len*=.5;len*=len;
  float s=1./max(abs(dir.x),abs(dir.y));
  vec2 stretch=vec2(1.+(s-1.)*len,1.-.5*len);
  float lobe=.5-.29*len,clip=1./lobe;
  vec3 sum=vec3(0.);float total=0.;
#define TAP(x,y,v) tap(sum,total,vec2(x,y)-f,dir,stretch,lobe,clip,v);
  TAP(0.,-1.,b) TAP(1.,-1.,c) TAP(-1.,1.,i) TAP(0.,1.,j) TAP(0.,0.,F) TAP(-1.,0.,e)
  TAP(1.,1.,k) TAP(2.,1.,l) TAP(2.,0.,h) TAP(1.,0.,g) TAP(1.,2.,o) TAP(0.,2.,n)
  vec3 low=min(min(F,g),min(j,k)),high=max(max(F,g),max(j,k));
  gl_FragColor=vec4(clamp(sum/total,low,high),1.);
}`;
  const SHARPEN = `${HEAD}
void main(){
  vec2 t=1./size;
  vec3 e=texture2D(src,uv).rgb,b=texture2D(src,uv-vec2(0.,t.y)).rgb,d=texture2D(src,uv-vec2(t.x,0.)).rgb,
    f=texture2D(src,uv+vec2(t.x,0.)).rgb,h=texture2D(src,uv+vec2(0.,t.y)).rgb;
  vec3 low=min(min(b,d),min(f,h)),high=max(max(b,d),max(f,h));
  vec3 lo=min(low,e)/max(4.*high,vec3(1e-4)),hi=(1.-max(high,e))/min(4.*low-4.,vec3(-1e-4));
  vec3 each=max(-lo,hi);
  float lobe=max(-.1875,min(max(each.r,max(each.g,each.b)),0.))*.87;
  gl_FragColor=vec4((lobe*(b+d+f+h)+e)/(4.*lobe+1.),1.);
}`;
  const make = (fragment) => {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'p');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const at = (name) => gl.getUniformLocation(program, name);
    gl.uniform1i(at('src'), 0);
    gl.uniform1i(at('still'), 1);
    return { program, size: at('size'), flip: at('flip'), covered: at('covered') };
  };
  const join = make(JOIN), edges = make(EDGES), sharpen = make(SHARPEN);
  if (!join || !edges || !sharpen) return nothing;
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const texture = () => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    return made;
  };
  const picture = texture(), still = texture();
  // Somewhere to draw between the passes.
  const stage = () => ({ texture: texture(), buffer: gl.createFramebuffer(), width: 0, height: 0 });
  const joined = stage(), enlarged = stage();
  function into(target, width, height) {
    if (target.width !== width || target.height !== height) {
      Object.assign(target, { width, height });
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
  }
  function pass(shader, from, width, height, flip) {
    gl.useProgram(shader.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.uniform2f(shader.size, width, height);
    gl.uniform1f(shader.flip, flip);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Only the parts of the exact pictures that changed are handed to the graphics card again.
  const scrap = document.createElement('canvas');
  let dirty = [], whole = true, held = '';
  function loadStill() {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, still);
    // Multiplied through by how solid each pixel is, so the edges of the exact parts do not turn dark.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const size = `${exact.width} ${exact.height}`;
    if (whole || held !== size || dirty.length > 60) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, exact);
      held = size;
    } else {
      for (const [x, y, w, h] of dirty) {
        const left = Math.max(0, x), top = Math.max(0, y), width = Math.min(exact.width, x + w) - left, height = Math.min(exact.height, y + h) - top;
        if (width <= 0 || height <= 0) continue;
        scrap.width = width;
        scrap.height = height;
        scrap.getContext('2d').drawImage(exact, left, top, width, height, 0, 0, width, height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, left, top, gl.RGBA, gl.UNSIGNED_BYTE, scrap);
      }
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    dirty = [];
    whole = false;
  }

  let on = false, waiting = false, soon = false, tooSlow = false;
  function paint() {
    if (!on || !video.videoWidth) return;
    const width = Math.max(video.videoWidth, exact.width), height = width === exact.width ? exact.height : video.videoHeight;
    // As many pixels as this screen actually shows of it, and no more than a 4K screen's.
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(box.width / width, box.height / height) * devicePixelRatio;
    const w = Math.min(3840, Math.round(width * scale)), h = Math.round((height * w) / width);
    if (w < 1 || h < 1) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    if (exact.width && (whole || dirty.length)) loadStill();
    gl.viewport(0, 0, width, height);
    into(joined, width, height);
    gl.useProgram(join.program);
    gl.uniform1f(join.covered, exact.width ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, still);
    pass(join, picture, width, height, 1);
    gl.viewport(0, 0, w, h);
    into(enlarged, w, h);
    pass(edges, joined.texture, width, height, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    pass(sharpen, enlarged.texture, w, h, -1);
    canvas.dataset.drawn = `${w}x${h}`;
  }
  // A device too slow to redraw every frame would fall behind, so it goes back to plain stretching.
  let seen = 0, missed = 0, shown = null, since = 0;
  function keepingUp(frame) {
    if (!frame) return;
    const now = performance.now();
    if (shown !== null) { seen++; missed += Math.max(0, frame.presentedFrames - shown - 1); }
    shown = frame.presentedFrames;
    if (now - since < 3000) return;
    if (since && seen > 45 && missed > seen * 0.4 && !document.hidden) { tooSlow = true; stop(); }
    since = now;
    seen = missed = 0;
  }
  function next() {
    if (waiting || !on) return;
    waiting = true;
    video.requestVideoFrameCallback((_now, frame) => { waiting = false; paint(); keepingUp(frame); next(); });
  }
  function stop() {
    on = false;
    canvas.hidden = true;
  }
  return {
    wanted(yes) {
      if (yes && tooSlow) return;
      if (on === yes) return;
      if (!yes) { stop(); return; }
      on = true;
      whole = true;
      shown = null;
      since = 0;
      canvas.hidden = false;
      paint();
      next();
    },
    // The exact pictures changed. Drawn once per screen refresh however often that happens, such as with every
    // movement of the mouse, so that drawing does not get in the way.
    redraw(rect) {
      if (rect) dirty.push(rect);
      else whole = true;
      if (!on || soon) return;
      soon = true;
      requestAnimationFrame(() => { soon = false; paint(); });
    },
  };
}

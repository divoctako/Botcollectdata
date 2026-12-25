const canvas = document.querySelector('.glass-canvas');
const shell = document.querySelector('.shell');
const surfaces = '.page-heading, .sidebar, .stat-card, .sync-panel, .table-wrap, .workbook-card, .login-panel, .error-list, .mini-empty, .search, .notice';
const photo = new Image();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let pointer;
let render;
let frame = 0;

const fragment = `
  precision highp float;
  uniform vec2 resolution;
  uniform vec4 rect;
  uniform float radius;
  uniform float material;
  uniform vec2 pointer;
  uniform vec2 crop;
  uniform sampler2D scene;

  vec3 samplePhoto(vec2 pixel) {
    return texture2D(scene, (pixel / resolution - 0.5) * crop + 0.5).rgb;
  }

  void main() {
    vec2 pixel = gl_FragCoord.xy;
    vec3 base = samplePhoto(pixel);
    if (material < 0.5) {
      gl_FragColor = vec4(mix(base, vec3(.85,.94,.90), .78), 1.);
      return;
    }
    vec2 halfSize = rect.zw * .5;
    vec2 local = pixel - rect.xy - halfSize;
    vec2 q = abs(local) - halfSize + radius;
    float distance = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - radius;
    if (distance > 0.) discard;
    float bevel = exp(distance / max(3., radius * .52));
    vec2 normal = length(max(q, 0.)) > .01 ? normalize(max(q, 0.)) :
      (q.x > q.y ? vec2(1.,0.) : vec2(0.,1.));
    normal *= sign(local);
    vec2 sampleAt = pixel - local * .09 - normal * bevel * min(halfSize.x, halfSize.y) * .42;
    float nearPointer = exp(-length(pixel - pointer) / max(32., radius * 5.));
    vec3 glass = (samplePhoto(sampleAt) * 2. + samplePhoto(sampleAt + 1.5)
                + samplePhoto(sampleAt - 1.5)) * .25;
    if (material < 1.5) {
      glass = mix(glass, vec3(.95,1.,.97), .68 - .23 * bevel);
    } else if (material < 2.5) {
      glass = mix(glass, vec3(.015,.11,.10), .80 - .22 * bevel);
    } else {
      vec2 lensCenter = rect.xy + rect.zw * vec2(.79,.5);
      if (all(greaterThanEqual(pointer, rect.xy)) && all(lessThanEqual(pointer, rect.xy + rect.zw)))
        lensCenter = pointer;
      vec2 delta = pixel - lensCenter;
      vec2 powers = pow(abs(delta / (rect.w * .27)), vec2(6.));
      float shape = powers.x + powers.y;
      if (shape < 1.06) {
        vec3 lens = samplePhoto(lensCenter + delta * (.86 - .43 * shape));
        glass = mix(glass, lens + .08 + .30 * smoothstep(.72,1.,shape), 1. - smoothstep(.94,1.06,shape));
      }
    }
    float glint = .07 + .16 * max(dot(normal, normalize(vec2(-.65,.85))), 0.) + .30 * nearPointer;
    gl_FragColor = vec4(glass + glint * bevel, 1.);
  }
`;
function createRenderer(gl) {
  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER, 'attribute vec2 position; void main(){ gl_Position = vec4(position, 0., 1.); }');
  attach(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, photo);
  const resolution = gl.getUniformLocation(program, 'resolution');
  const rect = gl.getUniformLocation(program, 'rect');
  const radius = gl.getUniformLocation(program, 'radius');
  const material = gl.getUniformLocation(program, 'material');
  const cursor = gl.getUniformLocation(program, 'pointer');
  const crop = gl.getUniformLocation(program, 'crop');

  return () => {
    canvas.hidden = false;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(canvas.clientWidth * scale));
    const height = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    const aspect = width / height * photo.naturalHeight / photo.naturalWidth;
    gl.uniform2f(crop, Math.min(1, aspect), Math.min(1, 1 / aspect));
    gl.uniform2f(resolution, width, height);
    const cursorPosition = reducedMotion.matches ? null : pointer;
    gl.uniform2f(cursor, cursorPosition ? cursorPosition.x * scale : -10000,
      cursorPosition ? height - cursorPosition.y * scale : -10000);
    gl.disable(gl.SCISSOR_TEST);
    gl.uniform1f(material, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.SCISSOR_TEST);
    for (const surface of shell.querySelectorAll(surfaces)) {
      const box = surface.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.top >= canvas.clientHeight) continue;
      const x = box.left * scale;
      const y = height - box.bottom * scale;
      const w = box.width * scale;
      const h = box.height * scale;
      gl.scissor(Math.floor(x), Math.floor(y), Math.ceil(w) + 1, Math.ceil(h) + 1);
      gl.uniform4f(rect, x, y, w, h);
      const corner = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0;
      gl.uniform1f(radius, Math.min(corner * scale, w / 2, h / 2));
      gl.uniform1f(material, surface.matches('.page-heading') ? 3 : surface.matches('.sidebar') ? 2 : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    document.documentElement.classList.add('glass-ready');
  };
}

function schedule() {
  if (frame || !render) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render?.();
  });
}

function initialize() {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false });
  if (gl && photo.naturalWidth) render = createRenderer(gl);
  schedule();
}

function moveLens(event) {
  if (reducedMotion.matches) return;
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
}

canvas.hidden = true;
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  canvas.hidden = true;
  document.documentElement.classList.remove('glass-ready');
  render = undefined;
});
canvas.addEventListener('webglcontextrestored', initialize);
shell.addEventListener('pointermove', moveLens);
shell.addEventListener('pointerdown', moveLens);
shell.addEventListener('pointerleave', () => { pointer = undefined; schedule(); });
new ResizeObserver(schedule).observe(shell);
new MutationObserver(schedule).observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
window.addEventListener('scroll', schedule, { passive: true });
window.addEventListener('resize', schedule);
reducedMotion.addEventListener('change', schedule);
photo.onload = initialize;
photo.src = '/glass-landscape.jpg';

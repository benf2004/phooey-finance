'use strict';

// Render the seven meshes in one WebGL context, one square per letter.
const TILE = 96;
const VIEW = [7 * TILE, TILE];
const centers = [-91, -57, -24, 9, 41, 73, 99];
const elevation = [1, -1, -1, 0, 2, 1, -1];
const tilt = [.045, -.095, .015, -.05, .06, .025, -.105];
const yaw = [-.33, -.14, -.13, .1, -.045, .19, .28];
const pitch = [.18, .26, .1, .23, .06, .17, .23];

const vertexSource = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
uniform vec2 offset, scale, bounds;
uniform vec4 angles;
out vec3 vNormal;
out vec3 vPoint;

void main() {
  vec3 c = cos(angles.xyz), s = sin(angles.xyz);
  mat3 rx = mat3(1,0,0, 0,c.x,s.x, 0,-s.x,c.x);
  mat3 ry = mat3(c.y,0,-s.y, 0,1,0, s.y,0,c.y);
  mat3 rz = mat3(c.z,s.z,0, -s.z,c.z,0, 0,0,1);
  mat3 rotation = rz * ry * rx;
  vec3 stretch = vec3(scale, 1. / (scale.x * scale.y));
  // As the base compresses, let the top flex and the lower half bulge.
  // Apply the inverse transpose of that deformation to the lighting normals.
  vec3 point = position * stretch;
  float bulge = (1. - scale.y) * -.018;
  float bend = angles.w * .016;
  float width = 1. + bulge * point.y;
  float slope = bulge * point.x + 2. * bend * point.y;
  point.x = point.x * width + bend * point.y * point.y;
  vec3 n = normal / stretch;
  n.x /= width;
  n.y -= n.x * slope;
  vPoint = rotation * point;
  vNormal = rotation * n;
  vec2 xy = vPoint.xy * (1. + vPoint.z * .0025) + vec2(offset.x, -offset.y);
  gl_Position = vec4(2. * xy / bounds, -vPoint.z / 48., 1.);
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vPoint;
uniform vec3 pigment;
out vec4 color;

float glint(vec3 r, vec3 light, vec3 size) {
  vec3 d = (r - normalize(light)) / size;
  return exp(-dot(d, d));
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 eye = normalize(vec3(-vPoint.xy, 370.));
  vec3 r = reflect(-eye, n);
  float front = max(0., dot(n, eye));
  float sky = smoothstep(-1., 1., n.y - n.x * .38);
  float rim = pow(1. - front, 2.8);

  // Richer color at grazing angles and a warm transmitted glow along the base.
  vec3 body = pow(pigment, vec3(1.39 - .64 * sky)) * (.34 + .66 * sky + .23 * front);
  body += pigment * vec3(.46, .23, .14) * pow(max(-n.y, 0.), 4.);
  body += vec3(.09, .047, .14) * rim;
  body += .18 * glint(r, vec3(-.3,.8,.55), vec3(.86,.5,.7));

  // Two soft boxes and a narrow rim reflect as the letters turn.
  float spec = .94 * glint(r, vec3(-.4,.71,.61), vec3(.38,.19,.27));
  spec += .69 * glint(r, vec3(.61,.55,.58), vec3(.16,.26,.16));
  spec += .54 * glint(r, vec3(-.9,.3,-.45), vec3(.15,.61,.25));
  spec += .36 * glint(r, vec3(.06,-.93,-.48), vec3(.66,.14,.16));
  body = mix(body, vec3(1.), clamp(spec + .24 * rim, 0., 1.));
  color = vec4(pow(max(body, vec3(0.)), vec3(1./2.2)), 1.);
}`;

// This GLB contains one untextured, indexed mesh per letter. The browser only
// needs positions, smooth normals and the base colors from the model.
function makeRenderer(canvas, model) {
  const gl = canvas.getContext('webgl2', {alpha: true, antialias: true});
  if (!gl) throw new Error('No WebGL 2 context');

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);

  const uniforms = {};
  for (const key of ['offset', 'scale', 'bounds', 'angles', 'pigment']) {
    uniforms[key] = gl.getUniformLocation(program, key);
  }
  const jsonSize = new DataView(model).getUint32(12, true);
  const scene = JSON.parse(new TextDecoder().decode(new Uint8Array(model, 20, jsonSize)));
  function upload(index, target) {
    const accessor = scene.accessors[index];
    const view = scene.bufferViews[accessor.bufferView];
    const data = new Uint8Array(model, 28 + jsonSize + view.byteOffset, view.byteLength);
    gl.bindBuffer(target, gl.createBuffer());
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return accessor;
  }
  const meshes = scene.meshes.map(({primitives: [mesh]}) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    for (const [slot, name] of ['POSITION', 'NORMAL'].entries()) {
      const attr = upload(mesh.attributes[name], gl.ARRAY_BUFFER);
      const stride = scene.bufferViews[attr.bufferView].byteStride || 0;
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 3, attr.componentType, !!attr.normalized, stride, 0);
    }
    const indices = upload(mesh.indices, gl.ELEMENT_ARRAY_BUFFER);
    const color = scene.materials[mesh.material].pbrMetallicRoughness.baseColorFactor;
    return {vao, indices, color: color.slice(0, 3)};
  });

  return function draw(poses, bounds = VIEW) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2fv(uniforms.bounds, bounds);
    poses.forEach((pose, i) => {
      if (!pose) return;
      const {x, y, roll, pitch, yaw, sx, sy} = pose;
      const {vao, indices, color} = meshes[i];
      gl.bindVertexArray(vao);
      gl.uniform3fv(uniforms.pigment, color);
      gl.uniform2f(uniforms.offset, x, y);
      gl.uniform4f(uniforms.angles, pitch, yaw, roll, pose.bend);
      gl.uniform2f(uniforms.scale, sx, sy);
      gl.drawElements(gl.TRIANGLES, indices.count, indices.componentType, 0);
    });
  };
}

const slot = document.querySelector('.jelly-slot');
const layer = slot.querySelector('.jelly-layer');
const poster = slot.querySelector('.jelly-poster');
const cue = slot.querySelector('.jelly-cue');
const reset = slot.querySelector('.jelly-reset');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const sheet = document.createElement('canvas');
const sprites = new Image();
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

let render, unit, pixels, pageWidth, floor, platforms;
let drag, frame, lastTime;

const letters = Array.from('phooey!', (char, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'jelly';
  const name = char === '!' ? 'Exclamation mark' : char === 'o' ? (i === 2 ? 'First o' : 'Second o') : char;
  button.setAttribute('aria-label', name);
  button.setAttribute('aria-describedby', 'jelly-help');
  const canvas = button.appendChild(document.createElement('canvas'));
  layer.appendChild(button);
  return {
    i, button, canvas, ctx: canvas.getContext('2d'), docked: true,
    vx: 0, vy: 0, squash: 0, spring: 0, angle: 0, spin: 0, compression: 0
  };
});

function measure() {
  // All positions live in document coordinates, including during edge scrolling.
  const box = slot.getBoundingClientRect();
  pageWidth = document.body.clientWidth;
  floor = document.body.offsetHeight - 2;
  platforms = Array.from(document.querySelectorAll('.project'), project => {
    const preview = project.querySelector('.preview').getBoundingClientRect();
    const rect = preview.width ? preview : project.getBoundingClientRect();
    return {left: rect.left, right: rect.right, top: rect.top + scrollY};
  });
  // The layout switch has a ledge of its own so landed letters leave it usable.
  const toggle = document.querySelector('.view-switch').getBoundingClientRect();
  if (toggle.width) {
    platforms.push({left: toggle.left - 24, right: toggle.right, top: toggle.top + scrollY});
  }
  unit = box.width / 225;
  const size = TILE * unit;
  const resolution = Math.ceil(size * clamp(devicePixelRatio, 1.5, 2));
  if (pixels !== resolution) {
    pixels = resolution;
    sheet.width = pixels * letters.length;
    sheet.height = pixels;
  }
  for (const b of letters) {
    const {i, button, canvas} = b;
    b.homeX = box.left + box.width / 2 + centers[i] * unit;
    b.homeY = box.top + scrollY + box.height / 2 + (elevation[i] - centers[i] * .065) * unit;
    // Resting extents of the projected meshes, measured from each local origin.
    b.radius = [17, 16, 16, 16, 15.5, 15, 11][i] * unit;
    b.head = [18, 27, 18, 18, 18, 18, 31][i] * unit;
    b.foot = [26, 17, 17.6, 17.4, 17.2, 26, 19.8][i] * unit;
    button.style.width = Math.max(32, b.radius * 2) + 'px';
    const height = Math.max(44, b.head + b.foot);
    button.style.height = height + 'px';
    button.style.top = (b.foot - b.head) / 2 + 'px';
    canvas.style.top = (height - b.foot + b.head) / 2 + 'px';
    canvas.style.width = canvas.style.height = size + 'px';
    if (canvas.width !== pixels || canvas.height !== pixels) {
      canvas.width = canvas.height = pixels;
      b.still = false;
    }
    if (b.docked) {
      b.x = b.homeX;
      b.y = b.homeY;
    }
  }
  wake();
}

function paint() {
  const poses = letters.map(b => {
    const {i, angle, squash, vx, vy} = b;
    const y = b.y + (b.grounded || b.compression ? b.foot * squash : 0);
    b.button.style.transform = `translate3d(${b.x}px,${y}px,0)`;
    // Keep settled meshes on their own canvases until they move again.
    const wasStill = b.still;
    b.still = !(angle || squash || vx || vy);
    if (b.still && wasStill) return null;
    return {
      x: (i - 3) * TILE, y: 0,
      roll: .065 + tilt[i] + angle, bend: angle,
      yaw: yaw[i] + angle * .7 + (reduced.matches ? 0 : clamp(vx / 2800, -.58, .58)),
      pitch: pitch[i] + squash * .8 - (reduced.matches ? 0 : clamp(vy / 3200, -.46, .46)),
      sx: 1 + .7 * squash, sy: 1 - squash
    };
  });
  if (render && poses.some(Boolean)) render(poses);
  for (const {ctx, i} of letters) {
    if (!poses[i]) continue;
    ctx.clearRect(0, 0, pixels, pixels);
    if (render) {
      ctx.drawImage(sheet, i * pixels, 0, pixels, pixels, 0, 0, pixels, pixels);
    } else {
      const {roll, sx, sy} = poses[i];
      const tile = sprites.naturalHeight;
      const size = pixels * 72 / TILE;
      ctx.save();
      ctx.translate(pixels / 2, pixels / 2);
      ctx.rotate(-roll);
      ctx.scale(sx, sy);
      ctx.drawImage(sprites, i * tile, 0, tile, tile, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }
}

function updateControls() {
  reset.hidden = letters.every(b => b.docked);
  cue.hidden = !reset.hidden;
}

function dock(b) {
  b.docked = true;
  b.grounded = false;
  b.x = b.homeX;
  b.y = b.homeY;
  b.vx = b.vy = b.angle = b.spin = b.squash = b.compression = 0;
  b.spring = reduced.matches ? 0 : 4;
}

function toss(b, vx, vy) {
  b.docked = b.grounded = false;
  b.compression = 0;
  b.vx = vx;
  b.vy = vy;
  b.spin = clamp(-vx / 180, -8, 8);
  b.spring = -4;
  updateControls();
  wake();
}

function support(x, bottom) {
  let surface = floor;
  for (const p of platforms) {
    // Leave a lane at the rounded corners, even on narrow phone screens.
    if (x >= p.left + 8 && x <= p.right - 8 && bottom <= p.top + .5) {
      surface = Math.min(surface, p.top);
    }
  }
  return surface;
}

function fly(b, dt) {
  const bottom = b.y + b.foot;
  b.x += b.vx * dt;
  b.vx *= Math.exp(-(b.grounded ? 6 : .3) * dt);
  if (b.x < b.radius || b.x > pageWidth - b.radius) {
    b.x = clamp(b.x, b.radius, pageWidth - b.radius);
    b.vx *= -.68;
    b.spring -= Math.min(7, Math.abs(b.vx) / 100);
    b.spin += b.vx / 200;
  }
  // One-way platforms catch a descending letter only if it crosses their top.
  const surface = support(b.x, bottom);
  if (b.compression > 0) {
    b.compression = Math.max(0, b.compression - dt);
    if (Math.abs(surface - bottom) < .01 && !reduced.matches) return;
    b.compression = 0;
  }
  b.vy += 2100 * dt;
  b.y += b.vy * dt;
  b.grounded = false;
  if (b.y < b.head) {
    b.y = b.head;
    b.vy = Math.abs(b.vy) * .55;
    b.spring = 6;
  }
  if (reduced.matches || b.y + b.foot > floor || (b.y + b.foot >= surface && b.vy >= 0)) {
    b.y = surface - b.foot;
    if (reduced.matches || b.vy < 95) {
      b.vy = 0;
      b.grounded = true;
      if (reduced.matches || Math.abs(b.vx) < 3) b.vx = 0;
    } else {
      b.compression = .045;
      b.spring = Math.min(11, b.vy / 87);
      b.spin -= b.vx / 230;
      b.vy *= -.52;
      b.vx *= .79;
    }
  }
}

// Two damped springs let the bulk and rotation overshoot independently.
function wobble(b, dt) {
  if (reduced.matches) {
    b.angle = b.spin = b.squash = b.spring = 0;
    return false;
  }
  const stretch = clamp((Math.abs(b.vx) - Math.abs(b.vy)) / 4900, -.21, .17);
  b.spring += (490 * (stretch - b.squash) - 13 * b.spring) * dt;
  b.squash = clamp(b.squash + b.spring * dt, -.3, .38);
  const lean = clamp(-b.vx / 2350, -.48, .48);
  b.spin += (175 * (lean - b.angle) - 10 * b.spin) * dt;
  b.angle = clamp(b.angle + b.spin * dt, -.75, .75);
  if (Math.abs(b.squash) + Math.abs(b.angle) + .06 * (Math.abs(b.spring) + Math.abs(b.spin)) < .002) {
    b.squash = b.spring = b.angle = b.spin = 0;
    return false;
  }
  return true;
}

// Loose letters nudge each other sideways so they can share a ledge.
function bump() {
  let moved = false;
  const loose = letters.filter(b => !b.docked && b !== drag?.letter);
  for (let i = 0; i < loose.length; i++) {
    const a = loose[i];
    for (let j = i + 1; j < loose.length; j++) {
      const b = loose[j];
      const overlap = a.radius + b.radius - Math.abs(b.x - a.x);
      if (overlap < .5 || Math.abs(a.y - b.y) > 24 * unit) continue;
      moved = true;
      const sign = a.x < b.x ? 1 : -1;
      a.x -= sign * overlap / 2;
      b.x += sign * overlap / 2;
      const impact = sign * (a.vx - b.vx);
      if (impact > 0) {
        a.vx -= sign * impact * .81;
        b.vx += sign * impact * .81;
        a.spring = b.spring = -Math.min(6, impact / 120);
      }
    }
  }
  return moved;
}

function followPointer(b) {
  b.x = clamp(drag.x + drag.dx, b.radius, pageWidth - b.radius);
  b.y = clamp(drag.y + drag.dy + scrollY, b.head, floor - b.foot);
}

function wake() {
  if (!frame) {
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  }
}

function tick(now) {
  const elapsed = clamp((now - lastTime) / 1000, .001, .05);
  lastTime = now;
  let moving = false;
  if (drag?.moved) {
    const edge = Math.min(72, innerHeight * .15);
    const amount = Math.max(0, drag.y + edge - innerHeight) - Math.max(0, edge - drag.y);
    if (amount) scrollBy({top: clamp(amount / edge, -1, 1) * 960 * elapsed, behavior: 'instant'});
    const b = drag.letter;
    const x = b.x, y = b.y;
    followPointer(b);
    b.vx = clamp((b.x - x) / elapsed, -2000, 2000);
    b.vy = clamp((b.y - y) / elapsed, -2000, 2000);
    moving = !!b.vx || !!b.vy;
  }
  const steps = Math.ceil(elapsed * 120);
  for (let n = 0; n < steps; n++) {
    for (const b of letters) {
      if (!b.docked && b !== drag?.letter) {
        fly(b, elapsed / steps);
        if (!b.grounded || b.vx) moving = true;
      }
      if (wobble(b, elapsed / steps)) moving = true;
    }
    if (bump()) moving = true;
  }
  paint();
  frame = moving ? requestAnimationFrame(tick) : null;
}

function grab(event, b) {
  if (drag || !event.isPrimary || event.button !== 0) return;
  b.button.setPointerCapture(event.pointerId);
  const {clientX: x, clientY: y} = event;
  drag = {
    letter: b, id: event.pointerId, x, y, startX: x, startY: y,
    dx: b.x - x, dy: b.y - y - scrollY, time: event.timeStamp,
    vx: 0, vy: 0, wasDocked: b.docked
  };
  b.grounded = false;
  b.vx = b.vy = b.compression = 0;
  b.spring = 5;
  wake();
}

function move(event) {
  if (event.pointerId !== drag?.id) return;
  const {clientX: x, clientY: y} = event;
  if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) > 3) {
    drag.moved = true;
    drag.letter.docked = false;
    updateControls();
  }
  if (x === drag.x && y === drag.y) return;
  // Estimate release speed over several pointer samples, independent of frame rate.
  const ms = Math.max(4, event.timeStamp - drag.time);
  const weight = 1 - Math.exp(-ms / 34);
  drag.vx += ((x - drag.x) * 1000 / ms - drag.vx) * weight;
  drag.vy += ((y - drag.y) * 1000 / ms - drag.vy) * weight;
  drag.x = x;
  drag.y = y;
  drag.time = event.timeStamp;
  wake();
}

function activate(b) {
  if (b.docked) toss(b, (b.i - 3) * 75, -460);
  else {
    dock(b);
    updateControls();
    wake();
  }
}

function release(event) {
  if (event.pointerId !== drag?.id) return;
  move(event);
  const b = drag.letter;
  if (drag.moved) {
    followPointer(b);
    const keep = clamp((100 - (event.timeStamp - drag.time)) / 70, 0, 1);
    toss(b, clamp(drag.vx * keep, -2100, 2100), clamp(drag.vy * keep, -2100, 2100));
  } else {
    activate(b);
  }
  drag = null;
}

function cancel(event) {
  if (!drag || (event.pointerId != null && event.pointerId !== drag.id)) return;
  if (drag.wasDocked) dock(drag.letter);
  drag = null;
  updateControls();
  wake();
}

function resetWord() {
  drag = null;
  letters.forEach(dock);
  updateControls();
  wake();
}

function listen() {
  const launches = {ArrowLeft: [-720, -320], ArrowRight: [720, -320], ArrowDown: [0, 400], ArrowUp: [0, -780]};
  for (const b of letters) {
    b.button.addEventListener('pointerdown', event => grab(event, b));
    b.button.addEventListener('pointermove', move);
    b.button.addEventListener('pointerup', release);
    b.button.addEventListener('lostpointercapture', cancel);
    b.button.addEventListener('pointercancel', cancel);
    b.button.addEventListener('click', event => {
      if (!event.detail && !drag) activate(b);
    });
    b.button.addEventListener('keydown', event => {
      if (drag || !launches[event.key]) return;
      event.preventDefault();
      toss(b, ...launches[event.key]);
    });
    b.button.addEventListener('pointerenter', event => {
      if (drag || reduced.matches || !b.docked || event.pointerType !== 'mouse') return;
      b.spring = 3;
      b.spin = 1.25;
      wake();
    });
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('scroll', () => {
    if (drag?.moved) wake();
  }, {passive: true});
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') resetWord();
  });
  reset.addEventListener('click', resetWord);
  const observer = new ResizeObserver(measure);
  observer.observe(document.body);
  observer.observe(slot);
  observer.observe(document.querySelector('.projects'));
  window.addEventListener('resize', measure);
  reduced.addEventListener('change', resetWord);
}

async function useSprites() {
  sprites.src = 'assets/phooey-brand/jelly-letters.webp';
  await sprites.decode();
  render = null;
  letters.forEach(b => { b.still = false; });
}

async function start() {
  // Keep the poster if the positioning rules failed to load.
  if (getComputedStyle(layer).position !== 'absolute') return;
  try {
    const response = await fetch('assets/phooey-brand/jelly.glb');
    if (!response.ok) throw new Error('Model unavailable');
    render = makeRenderer(sheet, await response.arrayBuffer());
    sheet.addEventListener('webglcontextlost', async () => {
      await useSprites();
      wake();
    });
  } catch {
    await useSprites();
  }
  measure();
  paint();
  poster.remove();
  layer.hidden = false;
  updateControls();
  listen();
  if (!reduced.matches) {
    letters.forEach((b, i) => {
      b.spring = Math.sin(i * .8 + 1) * 3;
      b.spin = Math.cos(i * .8 + 1) * 1.7;
    });
  }
}

start();

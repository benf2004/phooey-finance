'use strict';

// Render the seven meshes in one WebGL context, one square per letter.
const TILE = 112;
const VIEW = [7 * TILE, TILE];
const centers = [-91, -57, -24, 9, 41, 73, 99];
const elevation = [1, -1, -1, 0, 2, 1, -1];
const tilt = [.045, -.095, .015, -.05, .06, .025, -.105];
const yaw = [-.33, -.14, -.13, .1, -.045, .19, .28];
const pitch = [.18, .26, .1, .23, .06, .17, .23];

const vertexSource = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
uniform vec2 offset, scale, bounds, flex;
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
  float bend = angles.w * .012;
  float width = 1. + bulge * point.y;
  float slope = bulge * point.x + 2. * bend * point.y;
  point.x = point.x * width + bend * point.y * point.y;
  vec3 n = normal / stretch;
  n.x /= width;
  n.y -= n.x * slope;
  vPoint = rotation * point;
  vNormal = rotation * n;
  // On contact the middle rebounds first and the edges lag behind. Bend
  // along the impact normal and turn the highlights with the curved surface.
  vec2 tangent = vec2(-flex.y, flex.x) / max(length(flex), .0001);
  float across = dot(vPoint.xy, tangent);
  float curve = exp(-across * across / 215.);
  vPoint.xy += flex * (curve - .58);
  vNormal.xy += tangent * (2. * across / 215. * curve * dot(flex, vNormal.xy));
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
  // The page shows through the jelly. Curved edges hold more color, and
  // reflections stay bright even over dark content.
  float reflection = clamp(spec + .24 * rim, 0., 1.);
  float opacity = mix(.5, .98, clamp(1.25 * (1. - front) + reflection, 0., 1.));
  // Light spilling through the upper surface collects along the lower rim.
  float glow = smoothstep(.08, .5, front) * smoothstep(.15, .83, -n.y + .25 * n.x);
  body = pow(max(body, vec3(0.)), vec3(1.28)) + pigment * (.1 + .8 * glow);
  body = mix(body, vec3(1.), min(1., reflection + .1 * glow));
  // WebGL canvases composite into the page with premultiplied alpha.
  color = vec4(pow(min(body, vec3(1.)), vec3(1./2.2)) * opacity, opacity);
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
  for (const key of ['offset', 'scale', 'bounds', 'angles', 'pigment', 'flex']) {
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
      gl.uniform2f(uniforms.flex, pose.flexX, -pose.flexY);
      gl.drawElements(gl.TRIANGLES, indices.count, indices.componentType, 0);
    });
  };
}

const slot = document.querySelector('.jelly-slot');
const layer = slot.querySelector('.jelly-layer');
const poster = slot.querySelector('.jelly-poster');
const cue = slot.querySelector('.jelly-cue');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const sheet = document.createElement('canvas');
const textMetrics = document.createElement('canvas').getContext('2d');
const sprites = new Image();
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

let render, unit, pixels, pageWidth, floor, lanes;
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
    vx: 0, vy: 0, squash: 0, spring: 0, angle: 0, spin: 0, compression: 0,
    flexX: 0, flexY: 0, flexVX: 0, flexVY: 0
  };
});

// Keep the gaps between cards and the blank ends of wrapped lines open.
// All measurements are in document coordinates, including during edge scrolling.
function measureTargets() {
  const targets = [];
  const cards = new Map();
  const grid = document.querySelector('.projects').getBoundingClientRect();
  lanes = [];
  let previous;
  for (const el of document.querySelectorAll('.project')) {
    const rect = el.getBoundingClientRect();
    cards.set(el, rect);
    if (previous && previous.right < rect.left) {
      const lane = lanes.find(l => l.left === previous.right && l.right === rect.left);
      const bottom = Math.max(rect.bottom, previous.bottom) + scrollY;
      if (lane) lane.bottom = bottom;
      else lanes.push({left: previous.right, right: rect.left, top: rect.top + scrollY, bottom});
    }
    previous = rect;
  }

  function add(element, rect, above = 0, below = 0) {
    if (!rect.width || !rect.height) return;
    const card = cards.get(element.closest('.project'));
    targets.push({
      left: rect.left, right: rect.right,
      top: rect.top + above + scrollY, bottom: rect.bottom - below + scrollY,
      // The center of even the widest letter can slip through a gutter.
      minX: card && card.left > grid.left + 1 ? card.left : -Infinity,
      maxX: card && card.right < grid.right - 1 ? card.right : Infinity,
      round: element.matches('.portrait, .theme-toggle')
    });
  }

  const shapes = [
    '.brand img', '.email', '.theme-toggle', '.view-switch', '.skip-link:focus',
    '.preview', '.app-icon', '.project > .icon', '.portrait'
  ];
  for (const el of document.querySelectorAll(shapes.join(','))) {
    add(el, el.getBoundingClientRect());
  }

  const range = document.createRange();
  // Treat each social icon and its label as a single surface.
  for (const el of document.querySelectorAll('.socials a')) {
    range.selectNodeContents(el);
    add(el, range.getBoundingClientRect());
  }
  const text = 'h1, h2, h3, p, nav a:not(.email), footer a';
  for (const el of document.querySelectorAll(text)) {
    // Visiting text nodes avoids counting the layout boxes of nested spans
    // and preserves real line breaks, including the JParty availability note.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data.trim()) continue;
      const style = getComputedStyle(node.parentElement);
      textMetrics.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      const m = textMetrics.measureText('Hg');
      const above = (m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent) - m.actualBoundingBoxAscent;
      const below = (m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent) - m.actualBoundingBoxDescent;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) add(el, rect, above, below);
    }
  }
  return targets;
}

// Expand each target by the letter's resting outline once per layout change.
// Inside the grid, trim that expansion at the column edges. Keep a narrow
// route down the page margins on phones, too.
function boundsFor(b, target) {
  const left = Math.max(target.left - b.radius, target.minX);
  const right = Math.min(target.right + b.radius, target.maxX);
  const top = target.top - b.foot;
  const bottom = target.bottom + b.head;
  if (target.round) {
    return {round: true, x: (left + right) / 2, y: (top + bottom) / 2,
      rx: (right - left) / 2, ry: (bottom - top) / 2};
  }
  return {
    left: Math.max(left, b.radius + 8),
    right: Math.min(right, pageWidth - b.radius - 8),
    top, bottom
  };
}

function measure() {
  const box = slot.getBoundingClientRect();
  pageWidth = document.body.clientWidth;
  floor = document.body.offsetHeight - 2;
  const targets = measureTargets();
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
    b.bounds = targets.map(target => boundsFor(b, target));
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
    } else {
      b.x = clamp(b.x, b.radius, pageWidth - b.radius);
      b.y = clamp(b.y, b.head, floor - b.foot);
      b.still = false;
    }
  }
  wake();
}

// The 24px gutters are narrower than the meshes. Draw a gentle squeeze
// on entry and release without changing the letter-to-letter physics.
function squeeze(b) {
  if (b.docked || reduced.matches) return 0;
  for (const lane of lanes) {
    const depth = Math.min(b.y + b.foot - lane.top, lane.bottom - b.y + b.head);
    const distance = Math.max(lane.left - b.x, b.x - lane.right, 0);
    if (depth <= 0 || distance >= b.radius) continue;
    const width = (lane.right - lane.left) / (2 * b.radius);
    return clamp(1 - width, 0, .5) * Math.min(1, depth / (2 * b.radius)) * (1 - distance / b.radius);
  }
  return 0;
}

function paint() {
  const poses = letters.map(b => {
    const {i, angle, squash, vx, vy, flexX, flexY} = b;
    const y = b.y + (b.grounded || b.compression ? b.foot * squash - Math.abs(flexY) * .32 * unit : 0);
    b.button.style.transform = `translate3d(${b.x}px,${y}px,0)`;
    // Keep settled meshes on their own canvases until they move again.
    const wasStill = b.still;
    b.still = !(angle || squash || vx || vy || flexX || flexY);
    if (b.still && wasStill) return null;
    const pinch = squeeze(b);
    return {
      x: (i - 3) * TILE, y: 0,
      roll: .065 + tilt[i] + angle, bend: angle, flexX, flexY,
      yaw: yaw[i] + angle * .7 + (reduced.matches ? 0 : clamp(vx / 2800, -.58, .58)),
      pitch: pitch[i] + squash * .8 - (reduced.matches ? 0 : clamp(vy / 3200, -.46, .46)),
      sx: (1 + .7 * squash) * (1 - pinch), sy: 1 - squash + .24 * pinch
    };
  });
  if (render && poses.some(Boolean)) render(poses);
  for (const {ctx, i} of letters) {
    if (!poses[i]) continue;
    ctx.clearRect(0, 0, pixels, pixels);
    if (render) {
      ctx.drawImage(sheet, i * pixels, 0, pixels, pixels, 0, 0, pixels, pixels);
    } else {
      const {roll, sx, sy, flexX, flexY} = poses[i];
      const tile = sprites.naturalHeight;
      const size = pixels * 72 / TILE;
      ctx.save();
      ctx.translate(pixels / 2, pixels / 2);
      ctx.transform(1, flexY / 52, flexX / 52, 1, 0, 0);
      ctx.rotate(-roll);
      ctx.scale(sx, sy);
      ctx.drawImage(sprites, i * tile, 0, tile, tile, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }
}

function updateCue() {
  cue.hidden = letters.some(b => !b.docked);
}

function dock(b) {
  b.docked = true;
  b.grounded = false;
  b.x = b.homeX;
  b.y = b.homeY;
  b.vx = b.vy = b.angle = b.spin = b.squash = b.compression = 0;
  b.flexX = b.flexY = b.flexVX = b.flexVY = 0;
  b.spring = reduced.matches ? 0 : 4;
}

function toss(b, vx, vy) {
  b.docked = b.grounded = false;
  b.compression = 0;
  b.vx = vx;
  b.vy = vy;
  b.spin = clamp(-vx / 180, -8, 8);
  b.spring = -4;
  updateCue();
  wake();
}

// Sweep the whole step, keeping only the first face crossed. An object a
// letter was dragged inside can be exited freely, without a jump on release.
function advance(b, dx, dy) {
  const {x, y} = b;
  let time = 1, nx = 0, ny = 0;
  const sx = Math.sign(dx), sy = Math.sign(dy);

  function contact(t, normalX, normalY) {
    time = Math.max(0, t);
    nx = normalX;
    ny = normalY;
  }

  if (dx && (x + dx < b.radius || x + dx > pageWidth - b.radius)) {
    contact(((sx < 0 ? b.radius : pageWidth - b.radius) - x) / dx, -sx, 0);
  }
  if (dy) {
    const t = ((sy < 0 ? b.head : floor - b.foot) - y) / dy;
    if (t <= time) contact(t, 0, -sy);
  }

  for (const p of b.bounds) {
    if (p.round) {
      // Scale the inflated portrait or theme button to a unit circle and
      // intersect the path with its rim. The gradient gives the outward normal.
      const u = (x - p.x) / p.rx, v = (y - p.y) / p.ry;
      const du = dx / p.rx, dv = dy / p.ry;
      const dot = u * du + v * dv;
      if (dot >= -1e-10) continue;
      const length2 = du * du + dv * dv;
      const disc = dot * dot - length2 * (u * u + v * v - 1);
      if (disc < 0) continue;
      const t = (-dot - Math.sqrt(disc)) / length2;
      if (t < -1e-6 || t > time) continue;
      const ax = (u + t * du) / p.rx, ay = (v + t * dv) / p.ry;
      const length = Math.hypot(ax, ay);
      contact(t, ax / length, ay / length);
      continue;
    }

    if (dx) {
      const t = ((sx > 0 ? p.left : p.right) - x) / dx;
      if (t >= -1e-6 && t <= time) {
        const at = y + dy * t;
        if (at > p.top && at < p.bottom) contact(t, -sx, 0);
      }
    }
    if (dy) {
      const t = ((sy > 0 ? p.top : p.bottom) - y) / dy;
      if (t >= -1e-6 && t <= time) {
        const at = x + dx * t;
        // A slow side impact can leave the center exactly on a column edge.
        // Slide down that edge instead of snagging on every line beneath it.
        if (at > p.left + .01 && at < p.right - .01) contact(t, 0, -sy);
      }
    }
  }
  b.x = x + dx * time;
  b.y = y + dy * time;
  return {time, nx, ny};
}

const GRAVITY = 350; // CSS pixels per second squared, one sixth of the original pull.
const SPEED = 1.5;
const RESTITUTION = .65;
const RELEASE_SPEED = 225; // Only the speed into a docked letter counts.

function hit(b, nx, ny, speed) {
  if (speed < 48 || reduced.matches) return;
  const strength = Math.min(1, Math.sqrt(speed / 620));
  b.spring = 12 * strength * (Math.abs(ny) - Math.abs(nx));
  b.flexVX = 320 * strength * nx;
  b.flexVY = 320 * strength * ny;
}

function fly(b, dt) {
  if (reduced.matches) {
    advance(b, 0, floor);
    b.vx = b.vy = 0;
    b.grounded = true;
    return;
  }
  if (b.compression > 0) {
    b.compression = Math.max(0, b.compression - dt);
    return;
  }
  const {x, y} = b;
  const damping = b.grounded ? 6 : .14;
  b.vy += GRAVITY * dt;
  b.grounded = false;

  // Spend the remaining time on the reflected path so a glancing hit can
  // slide along an edge or strike a second face in the same step.
  let remaining = dt;
  for (let i = 0; i < 3 && remaining > 0; i++) {
    const {time, nx, ny} = advance(b, b.vx * remaining, b.vy * remaining);
    if (!nx && !ny) {
      remaining = 0;
      break;
    }
    remaining *= 1 - time;
    const impact = -(b.vx * nx + b.vy * ny);
    if (impact < 48) {
      b.vx += impact * nx;
      b.vy += impact * ny;
      if (ny < -.999) {
        b.grounded = true;
        b.vy = 0;
        if (Math.abs(b.vx) < 3) b.vx = 0;
      }
      continue;
    }

    hit(b, nx, ny, impact);
    b.spin += (ny * b.vx - nx * b.vy) / 230;
    const friction = ny === 0 ? .96 : .74;
    // A squeezed letter loses more sideways speed against a card edge.
    const bounce = ny !== 0 ? RESTITUTION : squeeze(b) > 0 ? .5 : .78;
    const impulse = (friction + bounce) * impact;
    b.vx = b.vx * friction + impulse * nx;
    b.vy = b.vy * friction + impulse * ny;
    if (ny === -1) {
      b.compression = .045;
      break;
    }
  }
  // The portrait can cradle a letter against the margin or a line of text.
  // If the contact iterations made no progress, let it sleep in that corner.
  if (remaining > 0 && !b.compression && Math.abs(b.x - x) + Math.abs(b.y - y) < .0001 && b.vy >= 0) {
    b.vx = b.vy = 0;
    b.grounded = true;
  }
  b.vx *= Math.exp(-damping * dt);
}

// Bending, squash and rotation recover at different rates.
function wobble(b, dt) {
  if (reduced.matches) {
    b.angle = b.spin = b.squash = b.spring = 0;
    b.flexX = b.flexY = b.flexVX = b.flexVY = 0;
    return false;
  }
  b.flexVX -= (330 * b.flexX + 8 * b.flexVX) * dt;
  b.flexVY -= (330 * b.flexY + 8 * b.flexVY) * dt;
  b.flexX += b.flexVX * dt;
  b.flexY += b.flexVY * dt;
  const stretch = clamp((Math.abs(b.vx) - Math.abs(b.vy)) / 4900, -.21, .17);
  b.spring += (490 * (stretch - b.squash) - 10.5 * b.spring) * dt;
  b.squash = clamp(b.squash + b.spring * dt, -.3, .38);
  const lean = clamp(-b.vx / 2350, -.48, .48);
  b.spin += (175 * (lean - b.angle) - 10 * b.spin) * dt;
  b.angle = clamp(b.angle + b.spin * dt, -.75, .75);
  const bending = Math.abs(b.flexX) + Math.abs(b.flexY) + .06 * (Math.abs(b.flexVX) + Math.abs(b.flexVY));
  if (bending < .04 && Math.abs(b.squash) + Math.abs(b.angle) + .06 * (Math.abs(b.spring) + Math.abs(b.spin)) < .002) {
    b.squash = b.spring = b.angle = b.spin = 0;
    b.flexX = b.flexY = b.flexVX = b.flexVY = 0;
    return false;
  }
  return true;
}

function loose(b) {
  return !b.docked && b !== drag?.letter;
}

function push(b, nx, ny, distance, impulse) {
  // Letter-to-letter separation must respect the same page edges as flight.
  const {time} = advance(b, nx * distance, ny * distance);
  b.vx += nx * impulse;
  b.vy += ny * impulse;
  if (ny < 0 && impulse > 0) b.compression = 0;
  if (b.vy < -1 || distance * time > .1) b.grounded = false;
}

// Each letter is a vertical capsule. Its rounded ends catch diagonal and
// head-on impacts, including the descenders on p and y and the dot of !.
function collide(a, b) {
  let freeA = loose(a), freeB = loose(b);
  if (!freeA && !freeB) return;
  const radius = a.radius + b.radius;
  const dx = b.x - a.x;
  if (Math.abs(dx) >= radius) return;
  const gap = Math.max(a.y - a.head - b.y - b.foot, b.y - b.head - a.y - a.foot);
  if (gap >= 0) return;
  const dy = reduced.matches ? 0 : Math.sign(b.y - a.y) * Math.max(0, gap + radius);
  const distance = Math.hypot(dx, dy);
  if (distance >= radius) return;
  const nx = distance ? dx / distance : 1;
  const ny = distance ? dy / distance : 0;
  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  const bounce = closing > 48 && !reduced.matches;
  // Release the struck letter before sharing the impulse.
  const target = a.docked ? a : b.docked ? b : null;
  const dislodge = bounce && target && target !== drag?.letter && closing > RELEASE_SPEED;
  if (dislodge) {
    target.docked = false;
    freeA = freeB = true;
  }
  // Don't drive a resting letter through a ledge when another lands on it.
  if (freeA && freeB) {
    if (a.grounded && ny < -.6) freeA = false;
    if (b.grounded && ny > .6) freeB = false;
  }
  const share = freeA && freeB ? .5 : 1;
  const shift = (radius - distance) * share;
  const impulse = Math.max(0, closing) * (bounce ? 1.87 : 1) * share;
  if (freeA) push(a, -nx, -ny, shift, impulse);
  if (freeB) push(b, nx, ny, shift, impulse);
  if (dislodge) {
    // Breaking the hold costs energy at each link in a chain reaction.
    const retained = Math.sqrt(1 - (RELEASE_SPEED / closing) ** 2);
    target.vx *= retained;
    target.vy *= retained;
  }
  if (bounce) {
    const kick = Math.min(10, closing / 50);
    hit(a, -nx, -ny, closing);
    hit(b, nx, ny, closing);
    a.spin -= nx * kick * .5;
    b.spin += nx * kick * .5;
  } else if (closing >= 0 && Math.abs(ny) > .6) {
    const upper = ny > 0 ? a : b;
    const lower = ny > 0 ? b : a;
    if (loose(upper) && (lower.grounded || lower.docked)) {
      upper.grounded = true;
      upper.vy = 0;
      if (Math.abs(upper.vx) < 3 || upper.x <= upper.radius || upper.x >= pageWidth - upper.radius) {
        upper.vx = 0;
      }
    }
  }
}

function followPointer(b) {
  const x = drag.x + drag.dx;
  const y = drag.y + drag.dy + scrollY;
  const distance = Math.hypot(x - b.homeX, y - b.homeY);
  const radius = clamp(20 * unit, 22, 36);
  // Let the initial pickup move freely. Once back in place, require a little
  // extra travel to pull the letter out again so the boundary doesn't jitter.
  if (distance > radius) drag.leftHome = true;
  const snap = drag.leftHome && distance <= radius * (drag.snapped ? 1.25 : 1);
  if (snap && !drag.snapped) b.spring = 5;
  drag.snapped = snap;
  b.x = snap ? b.homeX : clamp(x, b.radius, pageWidth - b.radius);
  b.y = snap ? b.homeY : clamp(y, b.head, floor - b.foot);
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
  const duration = elapsed * SPEED;
  const held = drag?.moved ? drag.letter : null;
  const startX = held?.x, startY = held?.y;
  let travelX = 0, travelY = 0;
  if (held) {
    const edge = Math.min(72, innerHeight * .15);
    const amount = Math.max(0, drag.y + edge - innerHeight) - Math.max(0, edge - drag.y);
    if (amount) scrollBy({top: clamp(amount / edge, -1, 1) * 960 * elapsed, behavior: 'instant'});
    followPointer(held);
    travelX = held.x - startX;
    travelY = held.y - startY;
    held.vx = clamp(travelX / duration, -1150, 1150);
    held.vy = clamp(travelY / duration, -800, 800);
    moving = !!travelX || !!travelY;
  }
  // Sweep a quick drag across intermediate positions so it can hit a letter
  // even when the pointer moves more than a letter width between frames.
  const steps = Math.ceil(Math.max(duration * 120, Math.hypot(travelX, travelY) / (12 * unit)));
  const dt = duration / steps;
  const bodies = [...letters].sort((a, b) => b.y - a.y);
  for (let n = 0; n < steps; n++) {
    if (held) {
      held.x = startX + travelX * (n + 1) / steps;
      held.y = startY + travelY * (n + 1) / steps;
    }
    for (const b of bodies) if (loose(b)) fly(b, dt);
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) collide(bodies[i], bodies[j]);
    }
    for (const b of bodies) {
      if (loose(b) && (!b.grounded || b.vx)) moving = true;
      if (wobble(b, dt)) moving = true;
    }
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
    vx: 0, vy: 0, wasDocked: b.docked, leftHome: !b.docked, snapped: false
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
    updateCue();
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
  if (b.docked) toss(b, (b.i - 3) * 44, -240);
  else {
    dock(b);
    updateCue();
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
    if (drag.snapped || (!drag.leftHome && Math.hypot(drag.vx, drag.vy) * keep < 450)) {
      dock(b);
      updateCue();
      wake();
    } else {
      toss(b, clamp(drag.vx * keep, -1150, 1150), clamp(drag.vy * keep, -800, 800));
    }
  } else {
    activate(b);
  }
  drag = null;
}

function cancel(event) {
  if (!drag || (event.pointerId != null && event.pointerId !== drag.id)) return;
  if (drag.wasDocked) dock(drag.letter);
  drag = null;
  updateCue();
  wake();
}

function resetWord() {
  drag = null;
  letters.forEach(dock);
  updateCue();
  wake();
}

function listen() {
  const launches = {ArrowLeft: [-400, -180], ArrowRight: [400, -180], ArrowDown: [0, 220], ArrowUp: [0, -340]};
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
  const observer = new ResizeObserver(measure);
  observer.observe(document.body);
  observer.observe(slot);
  observer.observe(document.querySelector('.projects'));
  observer.observe(document.querySelector('#about'));
  document.fonts.ready.then(measure);
  const skip = document.querySelector('.skip-link');
  skip.addEventListener('focus', measure);
  skip.addEventListener('blur', measure);
  window.addEventListener('resize', measure);
  reduced.addEventListener('change', resetWord);
}

async function useSprites() {
  sprites.src = 'assets/phooey-brand/jelly-letters.webp?v=d66f4054';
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
  updateCue();
  listen();
  if (!reduced.matches) {
    letters.forEach((b, i) => {
      b.spring = Math.sin(i * .8 + 1) * 3;
      b.spin = Math.cos(i * .8 + 1) * 1.7;
    });
  }
}

start();

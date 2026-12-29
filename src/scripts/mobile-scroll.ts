// One-page mobile site: landing -> aeroplane window -> photos -> landing.
//
// The document never scrolls. A single `pos` (px) moves along a loop of
// length `loop`, everything is placed from it with modulo arithmetic, and
// the smoothed scroll speed `vel` drives every distortion. Photos are drawn
// as bendable planes on one WebGL canvas; all text and the window are HTML.

/* ---------- look and feel (chosen in the scroll lab) ---------- */
const SIZE = 1.1;
const GAP = 1.8;
const RADIUS = 2;
const DEPTH = 0.8;
const FOLD = 0.5; // edges hinge away
const BEND = 0.3; // middle lags behind the finger
const BLUR = 0.15; // motion blur
const SPEED = 1;
const GLIDE = 1; // how far a flick coasts
const BLEED = 120; // px drawn behind iOS Safari's status and address bars
const DAY = "#f6f6f4";
const NIGHT = "#111111";

// Photos behind the name: id, centre x, centre y, width (screen fractions),
// parallax drift.
const LANDING: [string, number, number, number, number][] = [
  ["leclerc", 0.6, 0.215, 0.7, 0],
  ["darumas", 0.2, 0.39, 0.28, 0.064],
  ["aston-vcarb", 0.78, 0.42, 0.3, -0.061],
];

// CSS variable -> [shade up, shade down]
const THEME: Record<string, [string, string]> = {
  "--bg": [DAY, NIGHT],
  "--ink": ["#111111", "#f4f4f4"],
  "--w1": ["#f1f1ee", "#33363b"],
  "--w2": ["#cfd0cc", "#1c1e22"],
  "--w3": ["#b9bab6", "#131518"],
  "--wl": ["#ffffff", "#474b52"],
  "--s1": ["#e4e3de", "#5a5d62"],
  "--s2": ["#cbcac4", "#43464b"],
};

/* ---------- helpers ---------- */
const { sin, cos, exp, abs, min, max, PI } = Math;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (v: number, a: number, b: number) => min(b, max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const rgb = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const to = rgb(b);
  return `rgb(${rgb(a)
    .map((v, i) => Math.round(lerp(v, to[i], t)))
    .join(",")})`;
};

/* ---------- shaders ---------- */
const VERTEX = `#version 300 es
precision highp float;
in vec2 a;
uniform vec2 uRes, uCanvas, uSize; // screen, and canvas including its bleed
uniform vec3 uPos, uTilt; // tilt: yaw, roll, unused
uniform float uD, uVel, uFold, uBend;
out vec2 vUv;
out float vShade;
void main() {
  float cy = cos(uTilt.x), sy = sin(uTilt.x), cz = cos(uTilt.y), sz = sin(uTilt.y);
  vec2 q = a * uSize;
  q = vec2(cz * q.x - sz * q.y, sz * q.x + cz * q.y);
  vec3 p = vec3(cy * q.x, q.y, -sy * q.x) + uPos;

  // bend: the middle of the screen lags, the sides keep up
  float c = cos(clamp(p.x / uRes.x, -.5, .5) * 3.14159);
  p.y -= uVel * uBend * uRes.y * .13 * c;
  p.z -= abs(uVel) * uBend * uRes.x * .4 * (1. - c);

  // fold: past a line near each edge the photo curls away, harder at speed
  float h = uRes.y * .5;
  float over = max(0., abs(p.y) - h * .56) / h;
  float f = uFold * (.1 + min(abs(uVel), 1.) * 1.05);
  float k = 1. - exp(-over * over * f * 13.);
  p.z -= uD * .62 * k;
  p.x += sign(p.y) * uVel * k * uRes.x * .09;

  gl_Position = vec4(p.xy * 2. / uCanvas, 0., max(.06, (uD - p.z) / uD));
  vUv = vec2(a.x + .5, .5 - a.y);
  vShade = k * (1. - k) * .9 * (a.x + .3) - k * .5;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
in float vShade;
out vec4 color;
uniform sampler2D uTex;
uniform vec2 uSize, uCover;
uniform float uShift, uAlpha, uRadius, uBlur;
void main() {
  vec2 t = (vUv - .5) * uCover + .5;
  t.y += uShift;
  vec3 c = vec3(0.);
  if (uBlur < .002) c = texture(uTex, t).rgb;
  else {
    float lod = max(0., log2(uBlur * 85.));
    for (int i = 0; i < 12; i++)
      c += textureLod(uTex, t + vec2(0., (float(i) / 11. - .5) * uBlur), lod).rgb;
    c /= 12.;
  }
  c = c * (1. + min(vShade, 0.)) + max(vShade, 0.) * .22;
  vec2 q = abs((vUv - .5) * uSize) - uSize * .5 + uRadius;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - uRadius;
  float alpha = uAlpha * clamp(.5 - d / max(fwidth(d), .001), 0., 1.);
  color = vec4(c * alpha, alpha);
}`;

const UNIFORMS = [
  "uRes", "uCanvas", "uSize", "uPos", "uTilt", "uD", "uVel", "uFold", "uBend",
  "uCover", "uShift", "uAlpha", "uRadius", "uBlur",
] as const; // prettier-ignore

function createPlane(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
    throw new Error(gl.getProgramInfoLog(program) ?? "Shader link failed");
  gl.useProgram(program);

  const cols = 18;
  const rows = 26;
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= rows; y++)
    for (let x = 0; x <= cols; x++)
      vertices.push(x / cols - 0.5, y / rows - 0.5);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = y * (cols + 1) + x;
      indices.push(i, i + 1, i + cols + 1, i + 1, i + cols + 2, i + cols + 1);
    }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ELEMENT_ARRAY_BUFFER,
    new Uint16Array(indices),
    gl.STATIC_DRAW,
  );
  const location = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const u = Object.fromEntries(
    UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  return { u, count: indices.length };
}

/* ---------- types ---------- */
interface Photo {
  id: string;
  src: string;
  ratio: number;
  title: string;
  location: string;
  texture: WebGLTexture | null;
  loading: boolean;
  alpha: number;
  distance: number; // px from the middle of the screen, the short way round
}
// Centre-origin pixels, y down.
interface Pose {
  x: number;
  y: number;
  w: number;
  h: number;
  yaw: number;
  roll: number;
}
interface Item {
  photo: Photo;
  offset: number;
  pose: Pose;
  place: (y: number) => Pose;
}

/* ---------- engine ---------- */
export function mountMobileSite(root: HTMLElement): () => void {
  const el = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-m="${name}"]`)!;
  const stage = el("stage");
  const canvas = el<HTMLCanvasElement>("canvas");
  const landing = el("landing");
  const cabin = el("cabin");
  const windowButton = el("window");
  const view = el("view");
  const shadeEl = el("shade");
  const pane = el("pane");
  const caption = el("caption");
  const placeEl = el("place");

  const abort = new AbortController();
  const { signal } = abort;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const strength = calm ? 0 : 1;

  /* ----- shade and colour ----- */
  let shut = windowButton.getAttribute("aria-pressed") === "true";
  let shade = shut ? 1 : 0;
  let shadeVel = 0;
  let paintedShade = -1;
  let shadeHeld = false; // a finger has it, so the spring lets go

  function setShut(value: boolean) {
    shut = value;
    windowButton.setAttribute("aria-pressed", String(shut));
    windowButton.setAttribute(
      "aria-label",
      `Window shade, ${shut ? "open for light" : "close for dark"} mode`,
    );
  }
  windowButton.addEventListener("click", () => setShut(!shut), { signal });

  const themeColor = document.createElement("meta");
  themeColor.name = "theme-color";
  document.head.append(themeColor);

  function paintShade() {
    if (abs(shade - paintedShade) < 0.0005) return;
    paintedShade = shade;
    const t = clamp(shade, 0, 1);
    for (const name in THEME)
      root.style.setProperty(name, mix(...THEME[name], t));
    shadeEl.style.transform = `translate3d(0,${-92 + 91 * shade}%,0)`;
    themeColor.content = mix(DAY, NIGHT, t);
    document.documentElement.style.background = themeColor.content;
    document.body.style.background = themeColor.content;
  }

  function stepShade(dt: number) {
    if (shadeHeld) {
      // follows the finger, see pointermove
    } else if (calm) shade = shut ? 1 : 0;
    else {
      shadeVel += (((shut ? 1 : 0) - shade) * 150 - shadeVel * 21) * dt;
      shade += shadeVel * dt;
    }
    paintShade();
  }

  function unpaint() {
    themeColor.remove();
    document.documentElement.style.background = "";
    document.body.style.background = "";
  }

  /* ----- photos ----- */
  const list = [...el("photos").querySelectorAll<HTMLLIElement>("li")];
  const photos: Photo[] = list.map(({ dataset: d }) => ({
    id: d.id!,
    src: d.src!,
    ratio: Number(d.ratio),
    title: d.title!,
    location: d.location!,
    texture: null,
    loading: false,
    alpha: 0,
    distance: Infinity,
  }));

  const gl = canvas.getContext("webgl2", { antialias: true });
  if (!gl) {
    root.classList.add("fallback");
    for (const li of list) {
      if (li.querySelector("img")) continue;
      const img = new Image();
      img.loading = "lazy";
      img.alt = li.dataset.alt!;
      img.style.aspectRatio = li.dataset.ratio!;
      img.src = li.dataset.src!;
      li.replaceChildren(img, `${li.dataset.title}, ${li.dataset.location}`);
    }
    let raf = 0;
    let then = performance.now();
    const tick = (now: number) => {
      stepShade(min(0.05, (now - then) / 1000));
      then = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    el("home").addEventListener("click", () => window.scrollTo({ top: 0 }), {
      signal,
    });
    return () => {
      cancelAnimationFrame(raf);
      abort.abort();
      unpaint();
    };
  }

  // iOS Safari only draws ordinary, scrolled content behind its bars. So the
  // page is made taller than the screen by BLEED at each end, and parked
  // exactly that far down.
  const bleed = CSS.supports("-webkit-touch-callout", "none") ? BLEED : 0;
  if (bleed) {
    const park = () => {
      if (abs(window.scrollY - bleed) > 0.5)
        window.scrollTo({ top: bleed, behavior: "instant" });
    };
    root.style.setProperty("--bleed", `${bleed}px`);
    park();
    window.addEventListener("scroll", park, { signal });
    window.addEventListener("resize", park, { signal });
  }

  let plane = createPlane(gl);
  let destroyed = false;
  let inFlight = 0;

  async function load(photo: Photo) {
    photo.loading = true;
    inFlight++;
    try {
      const response = await fetch(photo.src, { signal });
      if (!response.ok) throw new Error(`${response.status} ${photo.src}`);
      const bitmap = await createImageBitmap(await response.blob());
      if (!destroyed && !gl!.isContextLost()) {
        photo.texture = gl!.createTexture();
        gl!.bindTexture(gl!.TEXTURE_2D, photo.texture);
        gl!.texImage2D(
          gl!.TEXTURE_2D,
          0,
          gl!.RGBA,
          gl!.RGBA,
          gl!.UNSIGNED_BYTE,
          bitmap,
        );
        gl!.generateMipmap(gl!.TEXTURE_2D);
        gl!.texParameteri(
          gl!.TEXTURE_2D,
          gl!.TEXTURE_MIN_FILTER,
          gl!.LINEAR_MIPMAP_LINEAR,
        );
        gl!.texParameteri(
          gl!.TEXTURE_2D,
          gl!.TEXTURE_WRAP_S,
          gl!.CLAMP_TO_EDGE,
        );
        gl!.texParameteri(
          gl!.TEXTURE_2D,
          gl!.TEXTURE_WRAP_T,
          gl!.CLAMP_TO_EDGE,
        );
        photo.alpha = 0;
      }
      bitmap.close();
      photo.loading = false;
    } catch (error) {
      if (!destroyed) {
        console.error("Photo failed to load", error);
        setTimeout(() => (photo.loading = false), 3000); // then try again
      }
    } finally {
      inFlight--;
    }
  }

  // Fetch what is within a few screens, nearest first; free what is far.
  function manageTextures() {
    for (const photo of photos)
      if (photo.texture && photo.distance > H * 6 && photo !== opened?.photo) {
        gl!.deleteTexture(photo.texture);
        photo.texture = null;
      }
    const wanted = photos
      .filter((p) => !p.texture && !p.loading && p.distance < H * 3)
      .sort((a, b) => a.distance - b.distance);
    while (inFlight < 4 && wanted.length) load(wanted.shift()!);
  }

  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault(), {
    signal,
  });
  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      for (const photo of photos) photo.texture = null;
      plane = createPlane(gl);
    },
    { signal },
  );

  /* ----- layout ----- */
  let W = 1;
  let H = 1;
  let cabinHeight = 0;
  let windowCentre = 0; // from the top of the cabin
  let galleryLength = 0;
  let loop = 1;
  let pos = 0;
  let target = 0;
  const pose = (): Pose => ({ x: 0, y: 0, w: 1, h: 1, yaw: 0, roll: 0 });

  const landingItems: Item[] = LANDING.flatMap(([id, x, y, width, drift]) => {
    const photo = photos.find((p) => p.id === id);
    if (!photo) return [];
    return {
      photo,
      offset: 0,
      pose: pose(),
      place: (top: number) => {
        const cy = top + (y - 0.5) * H;
        const w = width * W;
        return {
          x: (x - 0.5) * W,
          y: cy * (1 + drift),
          w,
          h: w / photo.ratio,
          yaw: 0,
          roll: 0,
        };
      },
    };
  });

  // Racing line: photos follow an S-curve fixed to the screen and bank
  // into each corner as they pass through it.
  const galleryItems: Item[] = photos.map((photo) => {
    const item: Item = {
      photo,
      offset: 0,
      pose: pose(),
      place: (top) => {
        const y = top + item.offset - H / 2;
        const w = W * SIZE * (photo.ratio < 1 ? 0.52 : 0.66);
        const k = (2 * PI) / (H * 1.15);
        const swing = W * 0.24 * (0.4 + 0.6 * DEPTH);
        const x = swing * sin(y * k + 0.5);
        return {
          x,
          y,
          w,
          h: w / photo.ratio,
          yaw: (-x / W) * 0.9,
          roll: -Math.atan(swing * k * cos(y * k + 0.5)) * 0.42,
        };
      },
    };
    return item;
  });

  function resize() {
    const start = H + cabinHeight;
    const progress = galleryLength
      ? (mod(pos, loop) - start) / galleryLength
      : -1;
    const screens = mod(pos, loop) / H;
    W = stage.clientWidth || 1;
    H = stage.clientHeight || 1;
    const dpr = min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round((H + bleed * 2) * dpr);
    cabinHeight = cabin.offsetHeight;
    windowCentre = windowButton.offsetTop + windowButton.offsetHeight / 2;
    let y = H * 0.08;
    for (const item of galleryItems) {
      const h = item.place(0).h;
      item.offset = y + h / 2;
      y += h + H * 0.045 * GAP;
    }
    galleryLength = max(y + H * 0.14, H * 1.8);
    loop = H + cabinHeight + galleryLength;
    // Stay on the same photo (or section) through a rotation or resize.
    pos = target =
      progress >= 0 ? H + cabinHeight + progress * galleryLength : screens * H;
    dirty = true;
  }

  /* ----- input ----- */
  let vel = 0;
  let drag: {
    id: number;
    x: number;
    y: number;
    last: number;
    time: number;
    moving: boolean;
    grab: boolean; // began on the shade while the page was still
  } | null = null;
  let flick = 0;
  let justDragged = false;
  let opened: Item | null = null; // photo being viewed
  let closing: Item | null = null; // last one viewed, until it has settled back
  let open = 0;
  let drawn: Item[] = [];
  let dirty = true;

  const close = () => (opened = null);

  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (opened) return void close();
      target += e.deltaY * (e.deltaMode ? 18 : 1) * SPEED;
    },
    { passive: false, signal },
  );
  root.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button || drag) return;
      const rect = pane.getBoundingClientRect();
      const onWindow = windowButton.contains(e.target as Node);
      drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        last: e.clientY,
        time: e.timeStamp,
        moving: false,
        // An open shade can be pulled from anywhere on the window. A closed
        // one lifts from its lower half, by the handle, so that swiping on
        // past the window doesn't also switch dark mode off.
        grab:
          onWindow &&
          abs(target - pos) < 30 &&
          (!shut || e.clientY > rect.top + rect.height / 2),
      };
      flick = 0;
      target = lerp(pos, target, 0.1); // catch a coasting page
    },
    { signal },
  );
  root.addEventListener(
    "pointermove",
    (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (
        !drag.moving &&
        Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 7
      ) {
        drag.moving = true;
        root.setPointerCapture(e.pointerId);
        close();
        // Only the way the shade can travel; the other way scrolls the page.
        const down = e.clientY - drag.y;
        shadeHeld =
          drag.grab &&
          abs(down) > abs(e.clientX - drag.x) &&
          (shut ? down < 0 : down > 0);
        if (shadeHeld) {
          drag.last = e.clientY;
          drag.time = e.timeStamp;
          shadeVel = 0;
        }
      }
      if (!drag.moving) return;
      if (shadeHeld) {
        const move = (e.clientY - drag.last) / (pane.clientHeight * 0.91);
        const seconds = max(1, e.timeStamp - drag.time) / 1000;
        shade = clamp(shade + move, 0, 1);
        shadeVel = clamp(lerp(shadeVel, move / seconds, 0.4), -8, 8);
        drag.last = e.clientY;
        drag.time = e.timeStamp;
        return;
      }
      const dy = drag.last - e.clientY;
      const dt = max(1, e.timeStamp - drag.time);
      target += dy * SPEED;
      flick = clamp(lerp(flick, (dy / dt) * 1000, 0.35), -3800, 3800);
      drag.last = e.clientY;
      drag.time = e.timeStamp;
    },
    { signal },
  );
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    justDragged = drag.moving;
    if (shadeHeld) {
      // Settle whichever way it was heading, keeping the finger's speed.
      if (e.timeStamp - drag.time > 90) shadeVel = 0;
      shadeHeld = false;
      setShut(shade + shadeVel * 0.15 > 0.5);
    } else if (drag.moving && e.timeStamp - drag.time < 90)
      target += flick * 0.42 * GLIDE * SPEED;
    drag = null;
    setTimeout(() => (justDragged = false), 40);
  };
  root.addEventListener("pointerup", release, { signal });
  root.addEventListener("pointercancel", release, { signal });

  root.addEventListener(
    "click",
    (e) => {
      if (!justDragged) return;
      e.stopPropagation();
      e.preventDefault();
    },
    { capture: true, signal },
  );
  root.addEventListener(
    "click",
    (e) => {
      if ((e.target as Element).closest("button")) return;
      if (opened) return void close();
      const rect = stage.getBoundingClientRect();
      const x = e.clientX - rect.left - W / 2;
      const y = e.clientY - rect.top - H / 2;
      for (let i = drawn.length - 1; i >= 0; i--) {
        const { pose: p, photo } = drawn[i];
        // undo the photo's roll (y is down here, up in the shader)
        const dx = cos(p.roll) * (x - p.x) - sin(p.roll) * (y - p.y);
        const dy = sin(p.roll) * (x - p.x) + cos(p.roll) * (y - p.y);
        if (photo.texture && abs(dx) < p.w / 2 && abs(dy) < p.h / 2) {
          opened = drawn[i];
          const title = document.createElement("b");
          title.textContent = photo.title;
          caption.replaceChildren(title, photo.location);
          break;
        }
      }
    },
    { signal },
  );
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") return void close();
      if (e.target !== root) return;
      const step = {
        ArrowDown: 0.3,
        ArrowUp: -0.3,
        PageDown: 0.85,
        PageUp: -0.85,
        " ": 0.85,
      }[e.key];
      if (!step) return;
      e.preventDefault();
      close();
      target += step * H;
    },
    { signal },
  );
  el("home").addEventListener(
    "click",
    () => {
      close();
      target = Math.round(pos / loop) * loop; // whichever start is nearer
    },
    { signal },
  );

  /* ----- frame ----- */
  let raf = 0;
  let then = performance.now();
  let time = 0;
  let nextTextureCheck = 0;
  let shownOpen = "";
  let city = "";
  let cityWidth = 1;

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    const dt = min(0.05, (now - then) / 1000);
    then = now;
    time += dt;

    const before = pos;
    pos +=
      (target - pos) *
      (calm && !drag
        ? 1
        : 1 - exp(-dt * (drag?.moving ? 28 : 6.5 / (0.55 + 0.45 * GLIDE))));
    const raw = clamp((pos - before) / max(dt, 0.001) / (H * 2.4), -1.2, 1.2);
    vel += (raw * strength - vel) * (1 - exp(-dt * 11));
    if (abs(vel) < 0.0005) vel = 0;
    const openBefore = open;
    open = calm
      ? opened
        ? 1
        : 0
      : open + ((opened ? 1 : 0) - open) * (1 - exp(-dt * 11));
    if (abs(open - (opened ? 1 : 0)) < 0.001) open = opened ? 1 : 0;
    stepShade(dt);

    // Section tops, each wrapped to lie between 1.5 screens below the top
    // of the screen and one loop above that.
    const edge = H * 1.5;
    const top = (start: number) => edge - mod(edge - (start - pos), loop);
    const landingTop = top(0);
    const cabinTop = top(H);
    const galleryTop = top(H + cabinHeight);

    for (const photo of photos) photo.distance = Infinity;
    const visible: Item[] = [];
    let nearest: Item | null = null;
    const gather = (items: Item[], sectionTop: number) => {
      for (const item of items) {
        item.pose = item.place(sectionTop);
        const d = abs(item.pose.y);
        item.photo.distance = min(item.photo.distance, d, abs(loop - d));
        if (
          sectionTop === galleryTop &&
          items === galleryItems &&
          (!nearest || d < abs(nearest.pose.y))
        )
          nearest = item;
        if (d - item.pose.h < H * 1.05 || item === opened) visible.push(item);
      }
    };
    gather(galleryItems, galleryTop);
    gather(landingItems, landingTop);
    drawn = visible;
    if (now > nextTextureCheck) {
      nextTextureCheck = now + 150;
      manageTextures();
    }

    if (opened) closing = opened;
    else if (open < 0.02) closing = null;
    if (closing && visible.includes(closing)) {
      visible.splice(visible.indexOf(closing), 1);
      visible.push(closing);
    }

    // HTML layers
    const showOpen = open.toFixed(2);
    if (showOpen !== shownOpen)
      root.style.setProperty("--open", (shownOpen = showOpen));
    if (abs(pos - before) > 0.001 || dirty) {
      landing.style.transform = `translate3d(0,${landingTop}px,0)`;
      landing.style.visibility = abs(landingTop) > H + bleed ? "hidden" : "";
      cabin.style.transform = `translate3d(0,${cabinTop}px,0)`;
      cabin.style.visibility =
        cabinTop > H + bleed || cabinTop < -cabinHeight - bleed ? "hidden" : "";
      view.style.transform = `translate3d(0,${clamp((cabinTop + windowCentre) / H - 0.5, -1, 1) * 9}%,0)`;
    }

    // City name running behind the photos
    const inGallery =
      smooth(H * 0.5, H * 0.2, galleryTop) *
      smooth(H * 0.9, H * 1.05, galleryTop + galleryLength);
    placeEl.style.opacity = String(inGallery * (1 - open));
    if (inGallery && nearest) {
      const name = (nearest as Item).photo.location.split(",")[0];
      if (name !== city) {
        city = name;
        placeEl.textContent = `${name}\u2002`.repeat(6);
        cityWidth = placeEl.offsetWidth / 6 || 1;
      }
      placeEl.style.transform = `translate3d(${-mod(pos * 0.45 + time * 14 * strength, cityWidth)}px,0,0)`;
    }

    // Canvas: skip the draw when nothing on it has changed
    const fading = visible.some((i) => i.photo.texture && i.photo.alpha < 1);
    if (
      dirty ||
      fading ||
      vel ||
      abs(pos - before) > 0.01 ||
      open !== openBefore
    )
      draw(visible, dt);
    dirty = false;
  }

  function draw(items: Item[], dt: number) {
    if (gl!.isContextLost()) return;
    const { u, count } = plane;
    gl!.viewport(0, 0, canvas.width, canvas.height);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform2f(u.uRes, W, H);
    gl!.uniform2f(u.uCanvas, W, H + bleed * 2);
    gl!.uniform1f(u.uD, H * 1.35);
    for (const photo of new Set(items.map((i) => i.photo)))
      if (photo.texture) photo.alpha = min(1, photo.alpha + dt * 2.5);

    for (const item of items) {
      const { photo } = item;
      if (!photo.texture) continue;
      const f = item === closing ? open : 0;
      let p = item.pose;
      if (f) {
        const h = min(H * 0.74, (W * 0.94) / photo.ratio);
        p = {
          x: lerp(p.x, 0, f),
          y: lerp(p.y, -H * 0.025, f),
          w: lerp(p.w, h * photo.ratio, f),
          h: lerp(p.h, h, f),
          yaw: lerp(p.yaw, 0, f),
          roll: lerp(p.roll, 0, f),
        };
      }
      const rest = 1 - f;
      const zoom = lerp(1 - 0.09 * DEPTH, 1, f); // slack for the inner parallax
      gl!.bindTexture(gl!.TEXTURE_2D, photo.texture);
      gl!.uniform3f(u.uPos, p.x, -p.y, 0);
      gl!.uniform2f(u.uSize, p.w, p.h);
      gl!.uniform3f(u.uTilt, p.yaw, p.roll, 0);
      gl!.uniform1f(u.uVel, vel * rest);
      gl!.uniform1f(u.uFold, FOLD * strength * rest);
      gl!.uniform1f(u.uBend, BEND * rest);
      gl!.uniform1f(u.uBlur, abs(vel) * BLUR * 0.34 * rest);
      gl!.uniform2f(u.uCover, zoom, zoom);
      gl!.uniform1f(u.uShift, clamp(p.y / H, -0.6, 0.6) * 0.07 * DEPTH * rest);
      gl!.uniform1f(
        u.uAlpha,
        photo.alpha * (item === closing ? 1 : 1 - open * 0.94),
      );
      gl!.uniform1f(u.uRadius, RADIUS);
      gl!.drawElements(gl!.TRIANGLES, count, gl!.UNSIGNED_SHORT, 0);
    }
  }

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  // The city's width is measured in Manrope, so measure again once it loads.
  document.fonts?.ready.then(() => (city = ""));
  raf = requestAnimationFrame(frame);

  return () => {
    destroyed = true;
    cancelAnimationFrame(raf);
    observer.disconnect();
    abort.abort();
    for (const photo of photos)
      if (photo.texture) gl.deleteTexture(photo.texture);
    root.style.removeProperty("--bleed");
    unpaint();
  };
}

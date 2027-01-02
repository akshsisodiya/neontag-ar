// Filming phone: camera, body points, live comparison with the player phones, marks, recording (issue #94).
//
// Nothing expensive happens while drawing: detection runs in its worker, the comparison in small timed steps
// (liveCompare.ts), the table is refreshed twice per second and the canvas only when a new picture was analysed.

import { Camera, CameraError } from '../src/ar/Camera';
import { FOV_DEFAULT_DEG, FOV_IPHONE_DEG } from '../src/ar/devicePose';
import { Tracker } from '../src/ar/Tracker';
import { DEFAULT_VISION_OPTIONS, VisionPipeline } from '../src/ar/VisionPipeline';
import { Viewport } from '../src/ar/Viewport';
import { LM, type DetectionFrame, type Landmark, type Track } from '../src/types';
import { h, setText } from '../src/ui/dom';
import { qrSvg } from '../src/ui/qr';
import { AGAINST_LIMIT, FIT_LIMIT, type PersonFit } from '../../shared/motionMatch';
import { slotLetter, type MtPhone, type PhoneClass, type Truth } from '../../shared/motionTest';
import { LiveCompare } from './liveCompare';
import { RelayLink } from './link';
import { consent, createSensorFeed, deviceName, keepScreenOn, pageUrl, store } from './page';
import { Recorder } from './recorder';

const BONES: readonly (readonly [number, number])[] = [
  [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER], [LM.LEFT_SHOULDER, LM.LEFT_ELBOW], [LM.LEFT_ELBOW, LM.LEFT_WRIST],
  [LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW], [LM.RIGHT_ELBOW, LM.RIGHT_WRIST], [LM.LEFT_SHOULDER, LM.LEFT_HIP],
  [LM.RIGHT_SHOULDER, LM.RIGHT_HIP], [LM.LEFT_HIP, LM.RIGHT_HIP], [LM.LEFT_HIP, LM.LEFT_KNEE], [LM.LEFT_KNEE, LM.LEFT_ANKLE],
  [LM.RIGHT_HIP, LM.RIGHT_KNEE], [LM.RIGHT_KNEE, LM.RIGHT_ANKLE],
];
const COLORS = ['#7fd1a8', '#8fb8ef', '#f0c674', '#d6a1e8', '#ef9a8f', '#8fd8e0'];
const QUIET = '#cfd6da';
/** A phone counts as sending when its last batch is not older than this. */
const FRESH_MS = 1500;
/** Pause between tries to get a lost camera back. */
const CAMERA_RETRY_MS = 3000;
/** Above this the comparison may miss a phone's movements. */
const MAX_CLOCK_ERROR_MS = 100;
/** Tracks are followed without the game's smoothing: smoothing would delay the hands by a changing amount. */
const RAW = { minCutoff: 1000, beta: 0, dCutoff: 1 };

const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** What the end-to-end test looks at. */
export interface FilmDebug {
  people: number[];
  /** People found in the last picture (`people` also holds those who were just lost). */
  poses: number;
  maxPeople: number;
  fps: number;
  inferenceMs: number;
  frames: number;
  phones: MtPhone[];
  received: Record<number, number>;
  rows: { person: number; best: number | null; fits: Record<number, { status: string; score: number }> }[];
  truth: Record<number, Truth>;
  recording: boolean;
  rowsStored: number;
  stepMs: number;
  positions: { id: number; x: number; y: number }[];
}

export function filmPage(root: HTMLElement): void {
  const feed = createSensorFeed(true);
  const phoneClass = h('select', { testid: 'film-class' }, ...([['', 'Please choose'], ['iphone', 'iPhone'], ['better-android', 'Better Android phone'], ['cheap-android', 'Cheap Android phone'], ['unknown', 'Something else']] as [PhoneClass | '', string][]).map(([v, text]) => h('option', { text, attrs: { value: v } })));
  const error = h('p', { class: 'error', testid: 'film-error', attrs: { role: 'alert' } });
  const go = h('button', { class: 'main', text: 'Everybody agreed: start the camera', testid: 'film-start' });
  root.replaceChildren(
    h('main', { class: 'page' }, h('h1', { text: 'Filming phone' }), consent('film'), h('label', null, 'What kind of phone is this? (needed for the speed check)', phoneClass), go, error),
  );

  const camera = new Camera();
  go.addEventListener('click', () => {
    if (!phoneClass.value) {
      setText(error, 'Choose first what kind of phone this is: the speed check needs it, and it cannot be changed later.');
      phoneClass.focus();
      return;
    }
    // Motion access first, inside the tap (iPhone). Without it the test still runs, only the compass check is missing.
    const asked = feed.request();
    go.disabled = true;
    setText(error, '');
    camera.start('environment').then(
      () => void asked.finally(() => run(root, camera, feed, phoneClass.value as PhoneClass)),
      (err: unknown) => {
        setText(error, err instanceof CameraError ? err.message : String(err));
        go.disabled = false;
      },
    );
  });
}

function run(root: HTMLElement, camera: Camera, feed: ReturnType<typeof createSensorFeed>, phoneClass: PhoneClass): void {
  const awake = keepScreenOn();
  const device = deviceName(navigator.userAgent);
  const fov = /^iOS/.test(device) ? FOV_IPHONE_DEG : FOV_DEFAULT_DEG;
  let build = 'unknown';
  void fetch('/healthz').then((r) => r.json()).then((j: { commit?: string | null }) => (build = j.commit?.slice(0, 12) ?? 'unknown'), () => undefined);

  // --- Page ------------------------------------------------------------------------------------------------------
  const canvas = h('canvas', { testid: 'film-canvas' });
  const hint = h('div', { class: 'film__hint', testid: 'film-hint' });
  const marks = h('div', { class: 'marks', testid: 'film-marks', hidden: true });
  // Exactly the shape of the camera picture: nobody may be detected outside of what the operator sees and can mark.
  const picture = h('div', { class: 'film__picture' }, camera.video, canvas);
  const stage = h('div', { class: 'film__stage' }, picture, hint, marks);
  const codeText = h('span', { class: 'bigcode', testid: 'film-code', text: '······' });
  const qrBox = h('div', { testid: 'film-qr' });
  const qrButton = h('button', { text: 'Hide QR code', testid: 'film-qr-toggle', on: { click: () => showQr(qrBox.hidden === true) } });
  const phonesBox = h('div', { testid: 'film-phones' });
  const speed = h('div', { class: 'numbers', testid: 'film-speed' });
  const max4 = h('button', { text: 'Up to 4 people', testid: 'film-max4', on: { click: () => setMaxPeople(4) } });
  const max8 = h('button', { text: 'Up to 8 people', testid: 'film-max8', on: { click: () => setMaxPeople(8) } });
  const table = h('table', { class: 'fits', testid: 'film-table' });
  const recordButton = h('button', { class: 'main', text: 'Record', testid: 'film-record', on: { click: () => (recorder ? void stopRecording() : startRecording()) } });
  const recState = h('div', { class: 'numbers', testid: 'film-rec-state', attrs: { role: 'status' } });
  const saveButton = h('button', { text: 'Save file', testid: 'film-save', hidden: true, on: { click: save } });
  const shareButton = h('button', { text: 'Share file', testid: 'film-share', hidden: true, on: { click: share } });
  const endButton = h('button', { text: 'End the test', testid: 'film-end', on: { click: endTest } });
  const side = h(
    'div',
    { class: 'film__side' },
    h('div', { class: 'row' }, codeText, qrButton),
    qrBox,
    phonesBox,
    h('div', { class: 'row' }, recordButton, saveButton, shareButton),
    recState,
    table,
    h('p', { class: 'quiet', text: `Points: how well a phone fits a person over the last 8 seconds. ${FIT_LIMIT} or more fits, ${AGAINST_LIMIT} or less does not. "-" = the phone or the hands say nothing yet. These limits are first guesses. About one stranger in six shows a letter just by chance, because each is compared with every phone. Tap a person to mark who it really is.` }),
    h('div', { class: 'row' }, max4, max8),
    speed,
    endButton,
  );
  root.replaceChildren(h('main', { class: 'film', testid: 'film' }, stage, side));

  // --- Relay -----------------------------------------------------------------------------------------------------
  let code = '', key = '';
  let ended = '';
  let phones: MtPhone[] = [];
  const heard = new Map<number, number>();
  const received: Record<number, number> = {};
  const clockErrors = new Map<number, number>();
  [code, key] = [...store.get('host').split(' '), '', ''];
  const link = new RelayLink(() => (key ? { t: 'host', code, key } : { t: 'host' }));
  link.onStatus = (s) => {
    if (s !== 'closed' || ended) return;
    if (key) {
      // The test on the server is over (server restarted, too old). The camera keeps running; a new code is needed.
      code = key = '';
      store.set('host', '');
      if (!recorder && link.reason) {
        link.connect();
        return;
      }
      ended = `The test on the server has ended (${link.reason}) Stop and save the recording to get a new code.`;
      return;
    }
    ended = link.reason || 'The connection to the server was closed.';
  };
  link.onMessage = (msg) => {
    if (msg.t === 'hosting') {
      const fresh = msg.code !== code || !qrBox.firstChild;
      code = msg.code;
      key = msg.key;
      store.set('host', `${code} ${key}`);
      phones = msg.phones;
      setText(codeText, code);
      if (fresh) {
        // Other phones may get the letters now.
        truth.clear();
        live.phones.clear();
        qrBox.replaceChildren(qrSvg(pageUrl(code), `Link for the player phones, code ${code}`), h('p', { class: 'quiet', text: `Scan with the player phones, or open ${pageUrl()} and type the code.` }));
        showQr(true);
      }
      link.send({ t: 'rec', on: recorder !== null });
    } else if (msg.t === 'phones') {
      phones = msg.phones;
    } else if (msg.t === 'motion') {
      heard.set(msg.slot, performance.now());
      received[msg.slot] = (received[msg.slot] ?? 0) + msg.s.length;
      clockErrors.set(msg.slot, msg.clockErr);
      live.addPhone(msg.slot, msg.t0, msg.s);
      recorder?.motion(msg.slot, msg.t0, msg.s, msg.compass, msg.clockErr, msg.screen, phones[msg.slot]?.device);
    }
  };
  function showQr(on: boolean): void {
    qrBox.hidden = !on;
    setText(qrButton, on ? 'Hide QR code' : 'Show QR code');
  }

  // --- Vision ----------------------------------------------------------------------------------------------------
  const live = new LiveCompare(fov, () => link.clock.toServer(performance.now()));
  const tracker = new Tracker({ oneEuro: RAW });
  const viewport = new Viewport();
  let maxPeople = 4;
  let pipeline = createPipeline();
  let visionText = 'Loading ...';
  let frames = 0;
  let poses = 0;
  let drawAsked = false;

  function createPipeline(): VisionPipeline {
    const p = new VisionPipeline({ maxPoses: maxPeople, finder: false });
    p.onFrame(onFrame);
    p.onError((err) => (visionText = `${err.message} Tap "Up to ${maxPeople} people" to start again.`));
    return p;
  }

  async function startPipeline(): Promise<void> {
    const mine = pipeline;
    try {
      await mine.init((stageName, f) => {
        if (mine === pipeline) visionText = `${stageName} ${Math.round(f * 100)} %`;
      });
      if (mine !== pipeline) return;
      visionText = '';
      if (cameraWorks()) mine.start(camera.video);
      else halted = true;
    } catch (err) {
      if (mine === pipeline) visionText = `Body detection could not start: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  function setMaxPeople(n: number): void {
    maxPeople = n;
    pipeline.dispose();
    pipeline = createPipeline();
    visionText = 'Loading ...';
    recorder?.setMaxPeople(serverNow(), n);
    void startPipeline();
    refresh();
  }

  function serverNow(): number {
    return link.clock.toServer(performance.now());
  }

  // --- Camera lost and found -------------------------------------------------------------------------------------
  /** Detection is paused because there is no picture. */
  let halted = false;
  let cameraError = '';
  let cameraDenied = false;
  let starting = false;
  let triedAt = -Infinity;
  let lostAt = -Infinity;

  let videoTime = -1;
  let videoMovedAt = -Infinity;

  /** An ended track is gone for good; a muted one without new pictures (a phone call on an iPhone) may come back by itself. */
  function cameraWorks(): boolean {
    const track = (camera.video.srcObject as MediaStream | null)?.getVideoTracks()[0];
    if (!camera.active || !track || track.readyState !== 'live') return false;
    return !track.muted || performance.now() - videoMovedAt < 1000;
  }

  /** Twice per second, and at once when the page comes back. Never feeds pictures of a dead camera to the detector. */
  function watchCamera(): void {
    if (camera.video.currentTime !== videoTime) {
      videoTime = camera.video.currentTime;
      videoMovedAt = performance.now();
    }
    if (cameraWorks()) {
      cameraError = '';
      cameraDenied = false;
      if (halted && pipeline.initResult) {
        halted = false;
        pipeline.start(camera.video);
      }
      return;
    }
    const now = performance.now();
    if (!halted) {
      halted = true;
      lostAt = now;
      pipeline.stop();
    }
    if (starting || document.visibilityState !== 'visible' || cameraDenied || now - triedAt < CAMERA_RETRY_MS) return;
    if (camera.active && now - lostAt < CAMERA_RETRY_MS) return;
    starting = true;
    triedAt = now;
    camera
      .start('environment')
      .catch((err: unknown) => {
        cameraError = err instanceof Error ? err.message : String(err);
        cameraDenied = err instanceof CameraError && err.code === 'denied';
      })
      .finally(() => {
        starting = false;
        triedAt = performance.now();
        refresh();
      });
  }

  function onFrame(frame: DetectionFrame): void {
    if (halted || !cameraWorks()) return;
    frames++;
    poses = frame.poses.length;
    tracker.update(frame);
    const seen = tracker.tracks(performance.now()).filter((t) => !t.stale);
    const t = link.clock.toServer(frame.captureTime);
    if (Number.isFinite(t)) {
      live.addFrame(t, frame.videoWidth, frame.videoHeight, seen);
      if (recorder) {
        recorder.frame(t, frame.videoWidth, frame.videoHeight, frame.inferenceMs, seen);
        if (recorder.end === 'full') void stopRecording();
      }
    }
    askDraw();
  }

  // --- Drawing ---------------------------------------------------------------------------------------------------
  const ctx = canvas.getContext('2d');
  let cssW = 0, cssH = 0, shape = 0;
  function resize(): void {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const aspect = camera.videoWidth > 0 && camera.videoHeight > 0 ? camera.videoWidth / camera.videoHeight : 16 / 9;
    cssW = Math.min(stage.clientWidth, stage.clientHeight * aspect);
    cssH = cssW / aspect;
    shape = aspect;
    picture.style.width = `${cssW}px`;
    picture.style.height = `${cssH}px`;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    askDraw();
  }
  new ResizeObserver(resize).observe(stage);

  function askDraw(): void {
    if (drawAsked) return;
    drawAsked = true;
    requestAnimationFrame(draw);
  }

  const truth = new Map<number, Truth>();
  let selected: number | null = null;

  function draw(): void {
    drawAsked = false;
    if (!ctx) return;
    // The picture changes its shape when the phone is turned.
    if (camera.videoHeight > 0 && Math.abs(camera.videoWidth / camera.videoHeight - shape) > 0.01) resize();
    viewport.configure({ screenW: cssW, screenH: cssH, videoW: camera.videoWidth, videoH: camera.videoHeight, zoom: 1, mirror: false });
    ctx.clearRect(0, 0, cssW, cssH);
    for (const t of tracker.tracks(performance.now())) {
      const row = live.rows.find((r) => r.person === t.id);
      const fits = row?.best && row.best.score >= FIT_LIMIT ? row.best.slot : null;
      const color = fits === null ? QUIET : COLORS[fits % COLORS.length];
      drawPerson(t, color, labelOf(t.id));
    }
  }

  function labelOf(id: number): string {
    const row = live.rows.find((r) => r.person === id);
    const fits = row?.best && row.best.score >= FIT_LIMIT ? `${nameOf(row.best.slot)} ${row.best.score.toFixed(1)}` : '?';
    const who = truth.get(id);
    return `#${id} ${fits}${who === undefined || who === null ? '' : `  [${markText(who)}]`}`;
  }

  function drawPerson(t: Track, color: string, label: string): void {
    if (!ctx) return;
    const at = (i: number): { x: number; y: number } => viewport.toScreen(t.landmarks[i]);
    ctx.globalAlpha = t.alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = t.id === selected ? 5 : 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of BONES) {
      if (t.landmarks[a].v < 0.5 || t.landmarks[b].v < 0.5) continue;
      const p = at(a), q = at(b);
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();
    const head = at(LM.NOSE);
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const w = ctx.measureText(label).width + 12;
    const x = Math.min(cssW - w / 2, Math.max(w / 2, head.x));
    const y = Math.max(34, head.y - 44);
    ctx.fillStyle = 'rgba(13,15,17,0.8)';
    ctx.fillRect(x - w / 2, y - 16, w, 22);
    ctx.fillStyle = color;
    ctx.fillText(label, x, y);
    ctx.globalAlpha = 1;
  }

  // --- Marks: who is it really? ------------------------------------------------------------------------------------
  const nameOf = (slot: number): string => phones[slot]?.name ?? `Player ${slotLetter(slot)}`;
  const markText = (who: Exclude<Truth, null>): string => (who === 'bystander' ? 'bystander' : slotLetter(who));

  function centre(lms: readonly Landmark[]): { x: number; y: number; r: number } {
    const p = [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER, LM.LEFT_HIP, LM.RIGHT_HIP].map((i) => viewport.toScreen(lms[i]));
    const x = p.reduce((s, q) => s + q.x, 0) / 4, y = p.reduce((s, q) => s + q.y, 0) / 4;
    return { x, y, r: Math.max(40, 1.6 * Math.max(...p.map((q) => Math.hypot(q.x - x, q.y - y)))) };
  }

  canvas.addEventListener('pointerdown', (ev) => {
    const box = canvas.getBoundingClientRect();
    const x = ev.clientX - box.left, y = ev.clientY - box.top;
    let best: number | null = null, bestD = 1;
    for (const t of tracker.tracks(performance.now())) {
      const c = centre(t.landmarks);
      const d = Math.hypot(c.x - x, c.y - y) / c.r;
      if (d < bestD) {
        bestD = d;
        best = t.id;
      }
    }
    selected = best;
    drawMarks();
    askDraw();
  });

  function setTruth(id: number, who: Truth): void {
    truth.set(id, who);
    recorder?.mark(serverNow(), id, who);
    selected = null;
    drawMarks();
    askDraw();
  }

  function drawMarks(): void {
    marks.hidden = selected === null;
    if (selected === null) return;
    const id = selected;
    marks.replaceChildren(
      h('p', { text: `Person #${id} is really:` }),
      h(
        'div',
        { class: 'row' },
        ...phones.map((p) => h('button', { text: `${slotLetter(p.slot)} · ${p.name}`, testid: `mark-${p.slot}`, on: { click: () => setTruth(id, p.slot) } })),
        h('button', { text: 'Bystander', testid: 'mark-bystander', on: { click: () => setTruth(id, 'bystander') } }),
        h('button', { text: 'Not sure', testid: 'mark-none', on: { click: () => setTruth(id, null) } }),
        h('button', { text: 'Cancel', on: { click: () => { selected = null; drawMarks(); askDraw(); } } }),
      ),
    );
  }

  // --- Recording ---------------------------------------------------------------------------------------------------
  let recorder: Recorder | null = null;
  let writing = false;
  let file: File | null = null;
  /** 'offered': given to the browser. It does not tell whether the file was really written. */
  let kept: 'no' | 'offered' = 'no';
  let busy = '';

  /** Before the only copy is thrown away. */
  function mayDrop(): boolean {
    if (recorder) return confirm('The recording is still running. Throw it away?');
    if (!file) return true;
    return confirm(
      kept === 'offered'
        ? `Is ${file.name} really in your downloads or files? Look first: after "OK" this page does not have it any more.`
        : 'The last recording is not saved yet. Throw it away?',
    );
  }

  function startRecording(): void {
    const start = serverNow();
    if (!Number.isFinite(start)) {
      busy = 'Wait a moment: no connection to the server yet.';
      refresh();
      return;
    }
    if (!mayDrop()) return;
    file = null;
    busy = '';
    const init = pipeline.initResult;
    recorder = new Recorder(start, {
      build, model: init?.model ?? 'lite', delegate: init?.delegate ?? 'unknown', detectMaxSize: DEFAULT_VISION_OPTIONS.detectMaxSize, device, phoneClass, facing: camera.facing, fovLongDeg: fov,
    });
    recorder.setMaxPeople(start, maxPeople);
    // Marks made before the start still hold for the people in view.
    const inView = new Set(tracker.tracks(performance.now()).map((t) => t.id));
    for (const [id, who] of truth) if (inView.has(id) && who !== null) recorder.mark(start, id, who);
    link.send({ t: 'rec', on: true });
    showQr(false);
    refresh();
  }

  async function stopRecording(): Promise<void> {
    const r = recorder;
    if (!r) return;
    recorder = null;
    r.stop();
    link.send({ t: 'rec', on: false });
    kept = 'no';
    writing = true;
    busy = 'Writing the file ...';
    recordButton.disabled = true;
    refresh();
    const parts = await r.write(pause);
    const stamp = new Date(r.start).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    writing = false;
    file = new File(parts, `lightops-motion-${stamp}.json`, { type: 'application/json' });
    busy = `${r.end === 'full' ? 'Stopped: the memory for one recording is full. ' : ''}Recording ready: ${clockText(r.ms)}, ${(file.size / 1e6).toFixed(1)} MB. Save it now.`;
    recordButton.disabled = false;
    if (ended && !key) {
      ended = '';
      link.connect();
    }
    refresh();
  }

  function save(): void {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const a = h('a', { attrs: { href: url, download: file.name } });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    kept = 'offered';
    busy = `Check now that ${file.name} is in your downloads. If not, tap "Save file" again. Keep it private.`;
    refresh();
  }

  function share(): void {
    if (!file) return;
    navigator.share({ files: [file] }).then(
      () => {
        kept = 'offered';
        busy = 'Handed over. Check that the file has arrived. Keep it private.';
        refresh();
      },
      (err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return; // closed without choosing
        busy = 'Sharing did not work. Use "Save file".';
        refresh();
      },
    );
  }

  const canShare = (f: File): boolean => {
    try {
      return typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [f] });
    } catch {
      return false;
    }
  };

  function endTest(): void {
    if (writing || !mayDrop()) return;
    file = null;
    recorder = null;
    ended = 'The test has ended.';
    store.set('host', '');
    link.close();
    pipeline.dispose();
    camera.stop();
    location.reload();
  }

  addEventListener('beforeunload', (ev) => {
    if (recorder || writing || file) ev.preventDefault();
  });

  // --- Twice per second --------------------------------------------------------------------------------------------
  function refresh(): void {
    const now = performance.now();
    watchCamera();
    phonesBox.replaceChildren(
      ...(phones.length
        ? phones.map((p) => {
            const on = p.online && now - (heard.get(p.slot) ?? -Infinity) < FRESH_MS;
            return h('div', null, h('span', { class: on ? 'dot on' : 'dot' }), `${slotLetter(p.slot)} · ${p.name}: ${on ? 'sending' : p.online ? 'connected, sends nothing' : 'gone'}${on && (clockErrors.get(p.slot) ?? 0) > MAX_CLOCK_ERROR_MS ? `, bad connection (clock ±${clockErrors.get(p.slot)} ms)` : ''}`);
          })
        : [h('div', { class: 'quiet', text: 'No player phone yet.' })]),
    );
    const s = pipeline.stats;
    setText(speed, visionText || (halted ? 'No detection without a camera picture.' : `${s.fps.toFixed(1)} detections per second, ${Math.round(s.inferenceMs)} ms each, looks for up to ${maxPeople} people (${pipeline.initResult?.delegate ?? ''})`));
    max4.disabled = maxPeople === 4 && !!pipeline.initResult;
    max8.disabled = maxPeople === 8 && !!pipeline.initResult;
    setText(recordButton, recorder ? 'Stop recording' : 'Record');
    recordButton.className = recorder ? 'stop' : 'main';
    recState.className = `numbers${recorder ? ' rec' : ''}`;
    setText(recState, recorder ? `Recording ${clockText(recorder.ms)} · memory ${Math.round(recorder.fill * 100)} %` : busy);
    saveButton.hidden = !file;
    shareButton.hidden = !file || !canShare(file);
    const unmarked = tracker.tracks(now).filter((t) => (truth.get(t.id) ?? null) === null).length;
    const notes = [];
    if (ended) notes.push(ended);
    else if (link.status !== 'open') notes.push('No connection to the server, trying again ...');
    if (halted && !cameraWorks()) notes.push(`The camera has stopped${recorder ? ', nothing is recorded' : ''}. ${cameraDenied ? `${cameraError} Then leave this page and come back to it.` : `Trying again ... ${cameraError}`}`.trim());
    if (feed.health === 'denied' || feed.health === 'nothing') notes.push('This phone gives no motion data: move it. Without it the test works worse and the compass cannot be checked.');
    if (recorder && unmarked) notes.push(`${unmarked} ${unmarked === 1 ? 'person' : 'people'} without a mark: tap them.`);
    if (!awake()) notes.push('The screen may switch off: touch it now and then.');
    setText(hint, notes.join(' '));
    hint.classList.toggle('warn', notes.length > 0);
    drawTable();
  }

  function cell(fit: PersonFit | undefined, best: boolean): HTMLElement {
    if (!fit || fit.motion.status !== 'compared') return h('td', { class: 'fits-none', text: '-' });
    const cls = fit.score >= FIT_LIMIT ? 'fits-yes' : fit.score <= AGAINST_LIMIT ? 'fits-no' : '';
    return h('td', { class: `${cls}${best ? ' best' : ''}`, text: fit.score.toFixed(1) });
  }

  function drawTable(): void {
    const slots = phones.map((p) => p.slot);
    table.replaceChildren(
      h('thead', null, h('tr', null, h('th', { text: 'Person' }), ...slots.map((s) => h('th', { text: slotLetter(s) })), h('th', { text: 'Best' }))),
      h(
        'tbody',
        null,
        ...live.rows.map((r) => {
          const who = truth.get(r.person) ?? null;
          return h(
            'tr',
            null,
            h('td', { text: `#${r.person}${who === null ? '' : ` ${markText(who)}`}` }),
            ...slots.map((s) => cell(r.fits.get(s), r.best?.slot === s)),
            h('td', { text: r.best && r.best.score >= FIT_LIMIT ? slotLetter(r.best.slot) : '?' }),
          );
        }),
      ),
    );
  }
  live.onRound = askDraw;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    link.wake();
    // iPhones end the camera while the page is in the background.
    triedAt = -Infinity;
    cameraDenied = false;
    refresh();
  });

  const debug = (): FilmDebug => ({
    people: tracker.tracks(performance.now()).map((t) => t.id),
    poses,
    maxPeople,
    fps: pipeline.stats.fps,
    inferenceMs: pipeline.stats.inferenceMs,
    frames,
    phones,
    received,
    rows: live.rows.map((r) => ({ person: r.person, best: r.best?.slot ?? null, fits: Object.fromEntries([...r.fits].map(([k, f]) => [k, { status: f.motion.status, score: f.score }])) })),
    truth: Object.fromEntries(truth),
    recording: recorder !== null,
    rowsStored: recorder?.rows ?? 0,
    stepMs: live.stepMs,
    positions: tracker.tracks(performance.now()).map((t) => {
      const c = centre(t.landmarks);
      const box = canvas.getBoundingClientRect();
      return { id: t.id, x: box.left + c.x, y: box.top + c.y };
    }),
  });
  (window as unknown as { __motionTest: () => FilmDebug }).__motionTest = debug;

  feed.start(link.clock, (t0, s) => {
    live.addPhone(null, t0, s);
    recorder?.motion(null, t0, s, feed.motion.source, link.clock.errorMs, feed.screenAngle);
  });
  link.connect();
  live.start();
  void startPipeline();
  setInterval(refresh, 500);
  refresh();
}

function clockText(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

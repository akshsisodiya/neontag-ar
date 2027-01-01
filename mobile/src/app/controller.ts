// What client/src/main.ts does on the web: which screen is shown, following the room's phase, messages to the player,
// create / join. Plain TypeScript, so it is tested without React.

import {
  DELETE_FAILED,
  DELETE_QUESTION,
  SIGN_OUT_FAILED,
  deletedMessage,
  friendlyError,
  isValidRoomCode,
  MOTION_WHY,
  leftMessage,
  loadSavedSignature,
  normalizeRoomCode,
  phaseNavigation,
  sanitizeName,
  saveSignature,
  signInMessage,
  SERVER_RESTART_TEXT,
  wantsOtherLook,
  type AccountView,
  type AuthProvider,
  type ClientMessage,
  type ErrorCode,
  type ModelVariant,
  type Phase,
  type RoomEndReason,
  type Route,
  type SignatureResult,
} from '../logic';
import type { Services } from './services';

export type AppRoute =
  | { name: 'home' }
  | { name: 'settings' }
  | { name: 'archeck' }
  | { name: 'practice' }
  | { name: 'scan'; returnTo: 'home' | 'lobby' }
  | { name: 'lobby' }
  /** The last match's results, opened from the lobby. */
  | { name: 'results' }
  | { name: 'match' };

export type ToastKind = 'info' | 'error' | 'success';
export interface Toast {
  id: number;
  text: string;
  kind: ToastKind;
}

export interface Dialog {
  title: string;
  text: string;
  okLabel: string;
  cancelLabel: string;
  /** Something is lost for good: the button of the answer says so. */
  danger?: boolean;
  onOk(): void;
  /** The cancel button. The back button closes the dialog without an answer. */
  onCancel?(): void;
}

/** A create / join that could not be sent for this long (no connection) is given up. The public server sleeps when nobody
 *  plays and needs up to a minute to wake up (docs/deployment.md). */
export const REQUEST_TIMEOUT_MS = 75_000;
/** After this long without a connection the player is told why it can take a while. */
const SLOW_REQUEST_MS = 5_000;
const TOAST_MS = 4000;
const RESTART_TOAST_MS = 8000;
const DELETED_TOAST_MS = 8000;
const NOT_CONNECTED = 'Not connected — try again in a moment';

/** The web app's routes, so its tested phase rules (ui/routing.ts) decide here too. */
function toWebRoute(r: AppRoute, phase: Phase | null): Route {
  switch (r.name) {
    case 'lobby':
      return { name: 'lobby' };
    case 'scan':
      return { name: 'calibrate', returnTo: r.returnTo };
    case 'results':
      return { name: 'results' };
    case 'practice':
      return { name: 'game', mode: 'practice' };
    case 'match':
      // One screen shows the running match and its result.
      return phase === 'ended' ? { name: 'results' } : { name: 'game', mode: 'online' };
    default:
      return { name: 'home' };
  }
}

function fromWebRoute(r: Route): AppRoute {
  switch (r.name) {
    case 'lobby':
      return { name: 'lobby' };
    case 'game':
    case 'results':
      return { name: 'match' };
    default:
      return { name: 'home' };
  }
}

/** The web texts speak of pages and tabs. */
function errorText(code: ErrorCode): string {
  return code === 'VERSION_MISMATCH' ? 'This version of Light Ops is too old — install the newest one' : friendlyError(code);
}

function leftText(reason: RoomEndReason, code: string | null): { text: string; kind: ToastKind } {
  if (reason === 'replaced') return { text: 'You continued this game on another device', kind: 'info' };
  return leftMessage(reason, code);
}

export class AppController {
  route: AppRoute = { name: 'home' };
  toast: Toast | null = null;
  dialog: Dialog | null = null;
  /** Code in Home's join field: after leaving a room, the way back in. */
  joinCode = '';
  /** Which request is on the way (label of the busy button). */
  requestKind: 'create' | 'join' | null = null;
  /** The request has been waiting for a connection for a while: the server may be waking up. */
  requestSlow = false;
  /** The sheet "Your account" is open. */
  accountOpen = false;
  /** Its button that waits for the server. */
  accountBusy: 'sign-out' | 'delete' | null = null;
  /** The screen's own answer to the back button (its menu). Set by the screen while it is shown. */
  onBack: (() => void) | null = null;

  private version = 0;
  private readonly listeners = new Set<() => void>();
  private readonly cleanup: Array<() => void> = [];
  private toastId = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private requestTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPhase: Phase | null = null;
  private lastCode: string | null;

  /** @param restart replaces all services, after the server address changed. */
  constructor(
    readonly services: Services,
    private readonly restart: (server: string) => void = () => undefined,
  ) {
    const { store, conn, account } = services;
    account.onResult = (result, provider) => {
      const message = signInMessage(result, provider);
      if (message) this.showToast(message.text, message.kind);
    };
    this.lastCode = store.session?.code ?? null;
    this.cleanup.push(
      store.subscribe(() => this.onStoreChange()),
      conn.onStatus(() => this.changed()),
      account.subscribe(() => this.onAccountChange()),
      store.onWelcome(({ resumed }) => this.onWelcome(resumed)),
      store.onLeft((reason) => this.onLeft(reason)),
      store.onServerRestart(() => this.showToast(SERVER_RESTART_TEXT, 'info', RESTART_TOAST_MS)),
      store.onError((code) => {
        // An expired session is reported by onLeft; NOT_IN_ROOM outside a room is a late echo.
        if (code === 'SESSION_EXPIRED' || (code === 'NOT_IN_ROOM' && !store.room)) return;
        this.showToast(errorText(code), 'error');
      }),
    );
  }

  dispose(): void {
    for (const off of this.cleanup) off();
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.clearRequestTimers();
    this.listeners.clear();
  }

  // For useSyncExternalStore: any change of the room, the connection or this object is a new version.
  readonly subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  readonly getVersion = (): number => this.version;

  // --- navigation ------------------------------------------------------------------------------------------

  navigate(route: AppRoute): void {
    const needsRoom = route.name === 'lobby' || route.name === 'results' || route.name === 'match';
    this.route = needsRoom && !this.services.store.room ? { name: 'home' } : route;
    this.dialog = null;
    this.accountOpen = false;
    this.changed();
  }

  /** Android back button or gesture. False: nothing to go back to, the system may close the app. */
  back(): boolean {
    if (this.dialog) {
      this.closeDialog();
      return true;
    }
    if (this.accountOpen) {
      this.closeAccount();
      return true;
    }
    if (this.onBack) {
      this.onBack();
      return true;
    }
    switch (this.route.name) {
      case 'home':
        return false;
      case 'scan':
        this.navigate({ name: this.route.returnTo });
        return true;
      case 'lobby':
      case 'match':
        this.askLeave();
        return true;
      case 'results':
        this.navigate({ name: 'lobby' });
        return true;
      case 'archeck':
        this.navigate({ name: 'settings' });
        return true;
      default:
        this.navigate({ name: 'home' });
        return true;
    }
  }

  askLeave(): void {
    const running = this.route.name === 'match' && this.lastPhase !== 'ended';
    this.dialog = {
      title: running ? 'Leave the match?' : 'Leave the room?',
      text: running
        ? 'The match goes on for the others while at least two players are left.'
        : 'You can join again with the room code.',
      okLabel: 'Leave',
      cancelLabel: 'Stay',
      onOk: () => {
        this.services.store.leave();
      },
    };
    this.changed();
  }

  /** Host only: the server refuses it from anybody else. */
  askEndMatch(): void {
    this.dialog = {
      title: 'End the match for everyone?',
      text: 'The results show the scores so far.',
      okLabel: 'End match',
      cancelLabel: 'Play on',
      onOk: () => {
        this.send({ t: 'end' });
      },
    };
    this.changed();
  }

  confirmDialog(): void {
    const d = this.dialog;
    this.closeDialog();
    d?.onOk();
  }

  cancelDialog(): void {
    const d = this.dialog;
    this.closeDialog();
    d?.onCancel?.();
  }

  closeDialog(): void {
    this.dialog = null;
    this.changed();
  }

  showToast(text: string, kind: ToastKind = 'info', ms = TOAST_MS): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toast = { id: ++this.toastId, text, kind };
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.toast = null;
      this.changed();
    }, ms);
    this.changed();
  }

  // --- room ------------------------------------------------------------------------------------------------

  /** Create and join wait for: a request on the way, a room being rejoined, or being in a room. */
  get canRequest(): boolean {
    const { store } = this.services;
    return !store.busy && !store.resuming && !store.session && !store.room;
  }

  setJoinCode(raw: string): void {
    this.joinCode = normalizeRoomCode(raw);
    this.changed();
  }

  create(): void {
    if (!this.canRequest) return;
    this.requestKind = 'create';
    this.services.store.create(this.playerName());
    this.watchRequest();
  }

  join(): void {
    if (!this.canRequest || !isValidRoomCode(this.joinCode)) return;
    this.requestKind = 'join';
    this.services.store.join(this.joinCode, this.playerName());
    this.watchRequest();
  }

  /** Gives up a create / join that is still waiting for a connection. */
  cancelRequest(): void {
    this.services.store.cancelRequest();
  }

  /** Sends a message; says so when there is no connection. */
  send(msg: ClientMessage): boolean {
    const sent = this.services.conn.send(msg);
    if (!sent) this.showToast(NOT_CONNECTED, 'error');
    return sent;
  }

  /** Keeps the scan on this phone and gives it to the room. False: not uploaded, the player can try again. */
  saveOutfit(res: SignatureResult): boolean {
    const { storage, store, conn } = this.services;
    saveSignature(res, storage);
    if (store.room && !conn.send({ t: 'signature', signature: res.signature, swatch: res.swatch })) {
      this.showToast('Not connected: the scan is saved on this phone. Tap Save again once reconnected.', 'error');
      return false;
    }
    this.showToast('Outfit saved', 'success');
    return true;
  }

  /** My character in the lobby; also for the next room. */
  pickLook(look: number): boolean {
    const me = this.services.store.me();
    if (!me || !this.send({ t: 'name', name: me.name, look })) return false;
    this.services.saveSettings({ look });
    return true;
  }

  // --- settings --------------------------------------------------------------------------------------------

  saveName(name: string): void {
    this.services.saveSettings({ name });
    this.changed();
  }

  // --- the optional account (ADR-0059) -----------------------------------------------------------------------

  /** Signing in leaves the app for a moment: not offered in a room or on the way into one. */
  get accountView(): AccountView {
    const { account, store } = this.services;
    return account.view(store.room !== null || store.session !== null || store.busy);
  }

  openAccount(): void {
    this.accountOpen = this.accountView.kind !== 'none';
    this.changed();
  }

  closeAccount(): void {
    this.accountOpen = false;
    this.changed();
  }

  signIn(provider: AuthProvider): void {
    const { account, conn } = this.services;
    // Without a connection the browser would only show its error page.
    const offline = conn.status === 'open' ? null : signInMessage('unavailable');
    if (offline) this.showToast(offline.text, offline.kind);
    else void account.signIn(provider);
  }

  async signOut(): Promise<void> {
    if (this.accountBusy) return;
    this.setAccountBusy('sign-out');
    const ok = await this.services.account.store.signOut();
    this.setAccountBusy(null);
    this.showToast(ok ? 'Signed out' : SIGN_OUT_FAILED, ok ? 'success' : 'error');
    if (ok) this.closeAccount();
  }

  askDeleteAccount(): void {
    this.dialog = {
      title: DELETE_QUESTION.title,
      text: DELETE_QUESTION.text,
      okLabel: DELETE_QUESTION.ok,
      cancelLabel: DELETE_QUESTION.cancel,
      danger: true,
      onOk: () => void this.deleteAccount(),
    };
    this.changed();
  }

  private async deleteAccount(): Promise<void> {
    const { store } = this.services.account;
    const provider = store.state.account?.provider;
    if (this.accountBusy || !provider) return;
    this.setAccountBusy('delete');
    const revocation = await store.deleteAccount();
    this.setAccountBusy(null);
    if (revocation) {
      this.closeAccount();
      this.showToast(deletedMessage(revocation, provider), 'success', DELETED_TOAST_MS);
    } else {
      this.showToast(store.state.account ? DELETE_FAILED : 'You were already signed out. To delete the account, sign in again first', 'error');
    }
  }

  private setAccountBusy(what: AppController['accountBusy']): void {
    this.accountBusy = what;
    this.changed();
  }

  private onAccountChange(): void {
    // Nothing to show any more, and the server does answer: a guest who came into a room, or sign-in was switched off.
    const { options } = this.services.account.store.state;
    if (this.accountOpen && this.accountView.kind === 'none' && options !== null && options.status !== 'down') this.accountOpen = false;
    this.changed();
  }

  setMuted(muted: boolean): void {
    this.services.saveSettings({ muted });
    this.changed();
  }

  setHaptics(haptics: boolean): void {
    this.services.saveSettings({ haptics });
    this.changed();
  }

  setLeftHanded(leftHanded: boolean): void {
    this.services.saveSettings({ leftHanded });
    this.changed();
  }

  /** The player's answer: may the others get the movement of this phone during a match in a public place? */
  setMovement(shared: boolean): void {
    this.services.motionAnswer.save(shared);
    this.changed();
  }

  /**
   * Public place and never answered: asks first, then goes on with either answer. The phone itself does not ask for these sensors, so
   * nothing may be sent before this question got a yes (ADR-0050).
   */
  afterMovementQuestion(next: () => void): void {
    const { store, motion } = this.services;
    if (store.room?.settings.place !== 'public' || motion.permission !== 'unknown') {
      next();
      return;
    }
    const answer = (shared: boolean) => (): void => {
      this.setMovement(shared);
      next();
    };
    this.dialog = {
      title: 'Share your movement?',
      text: `${MOTION_WHY} Without it the others confirm you with a tap. You can change this at any time in the match menu or in Settings.`,
      okLabel: 'Allow',
      cancelLabel: 'Don’t allow',
      onOk: answer(true),
      onCancel: answer(false),
    };
    this.changed();
  }

  setModel(model: ModelVariant): void {
    const { settings, vision } = this.services;
    if (settings.model === model) return;
    this.services.saveSettings({ model });
    vision.setModel(model).catch(() => this.showToast('Could not load that detection model', 'error'));
    this.changed();
  }

  changeServer(server: string): void {
    if (server === this.services.server) return;
    // The session token belongs to the old server.
    this.services.store.leave();
    this.restart(server);
  }

  // ---------------------------------------------------------------------------------------------------------

  private playerName(): string {
    return sanitizeName(this.services.settings.name, '');
  }

  private watchRequest(): void {
    const { store, conn } = this.services;
    conn.connect();
    this.clearRequestTimers();
    this.slowTimer = setTimeout(() => {
      this.requestSlow = store.busy && conn.status !== 'open';
      this.changed();
    }, SLOW_REQUEST_MS);
    this.requestTimer = setTimeout(() => {
      if (!store.busy || conn.status === 'open') return;
      store.cancelRequest();
      this.showToast('Cannot reach the game server — check your connection', 'error');
    }, REQUEST_TIMEOUT_MS);
  }

  private clearRequestTimers(): void {
    if (this.slowTimer) clearTimeout(this.slowTimer);
    if (this.requestTimer) clearTimeout(this.requestTimer);
    this.slowTimer = this.requestTimer = null;
    this.requestSlow = false;
  }

  private onStoreChange(): void {
    const { store } = this.services;
    this.lastCode = store.room?.code ?? store.session?.code ?? this.lastCode;
    if (!store.busy) this.clearRequestTimers();
    const prev = this.lastPhase;
    const phase = store.room?.phase ?? null;
    this.lastPhase = phase;
    // Every question of a running match is out of date with its end.
    if (phase === 'ended' && prev !== phase) this.dialog = null;
    this.follow(phaseNavigation(prev, phase, toWebRoute(this.route, prev), false));
    this.changed();
  }

  private onWelcome(resumed: boolean): void {
    const { store, storage, conn } = this.services;
    const room = store.room;
    if (!room) return;
    this.follow(phaseNavigation(null, room.phase, toWebRoute(this.route, room.phase), true));
    if (resumed) this.showToast(`Back in room ${room.code}`, 'success');
    // Use the scan saved on this phone when the server has none for this player.
    const saved = loadSavedSignature(storage);
    const me = store.me();
    if (saved && me && !me.signature) conn.send({ t: 'signature', signature: saved.signature, swatch: saved.swatch });
    // And the character picked earlier on this phone.
    const { look } = this.services.settings;
    if (me && wantsOtherLook(me, look)) conn.send({ t: 'name', name: me.name, look });
  }

  private onLeft(reason: RoomEndReason): void {
    const msg = leftText(reason, this.lastCode);
    // Not after being removed (the server refuses to let the player in again) or after a server restart (the room is gone).
    this.joinCode = this.lastCode && reason !== 'kicked' && reason !== 'restarted' ? this.lastCode : '';
    this.lastPhase = null;
    // Settings, AR check and a scan started from Home do not need the room.
    const r = this.route;
    if (r.name === 'lobby' || r.name === 'results' || r.name === 'match' || (r.name === 'scan' && r.returnTo === 'lobby')) this.navigate({ name: 'home' });
    this.showToast(msg.text, msg.kind, reason === 'restarted' ? RESTART_TOAST_MS : TOAST_MS);
  }

  private follow(target: Route | null): void {
    if (!target) return;
    const next = fromWebRoute(target);
    if (next.name !== this.route.name) this.navigate(next);
  }

  private changed(): void {
    this.version++;
    for (const cb of [...this.listeners]) cb();
  }
}

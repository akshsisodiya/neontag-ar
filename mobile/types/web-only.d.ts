// The reused web modules mention a few browser types in signatures and in default arguments that the native app always
// overrides. They are declared here, as small as possible, instead of adding the "DOM" library: with it, code that uses
// `window` or `document` by mistake would compile and then crash on the phone.

/** Never exists here. NativeVisionPipeline.start() and the native camera take no element. */
interface HTMLElement {
  readonly __webOnly: never;
}
interface HTMLVideoElement extends HTMLElement {
  readonly __video: never;
}

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Lock {
  readonly name: string;
}
interface LockOptions {
  signal?: AbortSignal;
  ifAvailable?: boolean;
}
interface LockManager {
  request(name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void> | undefined): Promise<void>;
}

interface Navigator {
  /** Not on phones: the app passes its own SlotLock. */
  readonly locks?: LockManager;
}

// Both exist in React Native, but its types do not declare them.
declare const navigator: Navigator;
declare const performance: { now(): number };

// Undefined at run time: the modules check with `typeof` before using them.
declare const sessionStorage: Storage | undefined;
declare const localStorage: Storage | undefined;
declare const location: { protocol: string; host: string };

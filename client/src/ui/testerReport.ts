// The report for testers (Settings, off by default; docs/design/recognition.md): one for the whole app, so it can still be shared after the
// match. It is text with numbers, and it leaves the phone only when the tester shares it.

import { createRecognitionReport } from '../game/recognitionReport';
import type { AppContext } from '../types';
import { placeLabel } from './format';

export const testerReport = createRecognitionReport({ now: () => performance.now() });

const FILE_NAME = 'light-ops-report.txt';

type Ctx = Pick<AppContext, 'saveSettings' | 'store' | 'toast'>;

interface UaData {
  getHighEntropyValues?(hints: string[]): Promise<{ model?: string; platformVersion?: string }>;
}

/** Android browsers hide the phone model in their description ("Android 10; K") and tell it only on request. */
let model = '';
let asked = false;
export function askPhoneModel(): void {
  const data = (navigator as Navigator & { userAgentData?: UaData }).userAgentData;
  if (asked || !data?.getHighEntropyValues) return;
  asked = true;
  data.getHighEntropyValues(['model', 'platformVersion']).then(
    (v) => (model = [v.model, v.platformVersion].filter(Boolean).join(', ')),
    () => undefined,
  );
}

export function setTesterReport(ctx: Ctx, on: boolean): void {
  ctx.saveSettings({ testerReport: on });
  if (on) askPhoneModel();
  else testerReport.clear();
}

/** The web app has no version number: the name of its script changes with every release. */
function build(): string {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  return src.split('/').pop()?.replace(/\.js.*$/, '') || 'dev';
}

export function testerReportText(ctx: Pick<Ctx, 'store'>): string {
  const place = ctx.store.room?.settings.place;
  return testerReport.text({ app: `web ${build()}`, phone: model ? `${model}; ${navigator.userAgent}` : navigator.userAgent, place: place ? placeLabel(place) : null });
}

/** Call it inside a tap: the share sheet opens only then. Without one the file is downloaded. */
export async function shareTesterReport(ctx: Ctx): Promise<void> {
  const file = new File([testerReportText(ctx)], FILE_NAME, { type: 'text/plain' });
  if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      // The user closed the share sheet. Other failures: download it instead.
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = FILE_NAME;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  ctx.toast('Report saved as a file', 'success');
}

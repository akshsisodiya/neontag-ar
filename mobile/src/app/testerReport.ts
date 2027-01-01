// The report for testers on the phone (client/src/game/recognitionReport.ts): off by default, in memory only, and it leaves the phone only
// through the system's Share sheet.

import { Platform, Share } from 'react-native';
import { createRecognitionReport, type LocalSettings, type RecognitionReport, type RecognitionSample } from '../logic';
import type { AppVersion } from './services';

/** Android refuses texts of about half a million letters. The start has the sums and the MISSED marks, the end the newest looks. */
const MAX_SHARED = 120_000;

interface ReportDeps {
  settings: Readonly<Pick<LocalSettings, 'testerReport'>>;
  saveSettings(patch: Partial<LocalSettings>): void;
  version: AppVersion | null;
  /** iOS only: the model as Apple counts it, for example iPhone14,5. */
  deviceModel?: string | null;
}

export class TesterReport {
  private readonly report: RecognitionReport = createRecognitionReport({ now: () => performance.now() });

  constructor(private readonly deps: ReportDeps) {}

  get on(): boolean {
    return this.deps.settings.testerReport;
  }

  /** Off also forgets what was noted. */
  setOn(testerReport: boolean): void {
    this.deps.saveSettings({ testerReport });
    if (!testerReport) this.report.clear();
  }

  add(sample: RecognitionSample): void {
    this.report.add(sample);
  }

  missed(): void {
    this.report.missed();
  }

  lines(): string[] {
    return this.report.lines();
  }

  /** @param place of the room, if there is one. */
  text(place: string | null): string {
    const { version, deviceModel } = this.deps;
    return shorten(this.report.text({ app: `${Platform.OS} app ${version?.versionName ?? '(version unknown)'}`, phone: phoneModel(deviceModel), place }), MAX_SHARED);
  }

  async share(place: string | null): Promise<void> {
    await Share.share({ title: 'Light Ops recognition report', message: this.text(place) });
  }
}

/** Whole lines from the start and from the end. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  const head = text.slice(0, text.lastIndexOf('\n', half));
  const tail = text.slice(text.indexOf('\n', text.length - half) + 1);
  return `${head}\n[left out: ${text.length - head.length - tail.length} letters]\n${tail}`;
}

/** Android tells maker and model. iOS tells only the kind of device, so the native side passes the model. Never the name that the owner gave the phone. */
export function phoneModel(model?: string | null): string {
  if (Platform.OS === 'android') {
    const { Manufacturer, Model, Release } = Platform.constants;
    return `${Manufacturer} ${Model}, Android ${Release}`;
  }
  if (Platform.OS === 'ios') {
    const { interfaceIdiom, osVersion } = Platform.constants;
    return `${model || (interfaceIdiom === 'pad' ? 'iPad' : 'iPhone')}, iOS ${osVersion}`;
  }
  return Platform.OS;
}

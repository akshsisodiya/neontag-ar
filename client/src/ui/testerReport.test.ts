import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersonInView } from '../game/MatchEngine';
import { setTesterReport, shareTesterReport, testerReport, testerReportText } from './testerReport';

type Ctx = Parameters<typeof shareTesterReport>[0];

const person = { trackId: 1, lost: false, foundBy: 'skeleton', height: 0.5, outfit: 'full', countsFor: 'anna-id', aimed: true, playerId: 'anna-id', sure: true, reason: 'named', limit: 0.7, distances: [{ playerId: 'anna-id', distance: 0.3 }] } as PersonInView;

function setup(): { ctx: Ctx; saved: unknown[]; share: ReturnType<typeof vi.fn> } {
  const saved: unknown[] = [];
  const share = vi.fn(async (_data: { files: File[] }) => undefined);
  vi.stubGlobal('navigator', { userAgent: 'Test browser', share, canShare: () => true });
  vi.stubGlobal('document', { querySelector: () => ({ src: 'https://x/assets/main-Ab12.js' }) });
  const ctx = {
    saveSettings: (p: unknown) => saved.push(p),
    store: { room: { settings: { place: 'private' }, players: [{ id: 'anna-id', name: 'Anna', signature: [0.123] }] } },
    toast: () => undefined,
  } as unknown as Ctx;
  return { ctx, saved, share };
}

afterEach(() => {
  testerReport.clear();
  vi.unstubAllGlobals();
});

describe('report for testers', () => {
  it('shares one text file with the phone and the build, without names, ids or scans', async () => {
    const { ctx, share } = setup();
    testerReport.add({ people: [person], fps: 12, inferenceMs: 40 });
    testerReport.missed();
    await shareTesterReport(ctx);
    const text = await (share.mock.calls[0][0] as { files: File[] }).files[0].text();
    expect(text).toContain('App: web main-Ab12');
    expect(text).toContain('Phone: Test browser');
    expect(text).toContain('Place: Normal');
    expect(text).toContain('MISSED pressed: 1');
    expect(text).not.toMatch(/anna|0\.123/i);
  });

  it('switched off it forgets everything', () => {
    const { ctx, saved } = setup();
    testerReport.add({ people: [person] });
    setTesterReport(ctx, false);
    expect(saved).toEqual([{ testerReport: false }]);
    expect(testerReport.lines()).toEqual([]);
    expect(testerReportText(ctx)).toContain('Looks: 0');
  });
});

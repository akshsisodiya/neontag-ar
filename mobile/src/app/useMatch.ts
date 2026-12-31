// A MatchSession for as long as a screen is shown.

import { useEffect, useLayoutEffect, useState } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';
import type { PlayMode } from '../logic';
import { HudStore } from './hudStore';
import { MatchSession } from './matchSession';
import type { Services } from './services';

export interface Match {
  hud: HudStore;
  /** null for a moment: the system is asked whether it should show less motion. */
  session: MatchSession | null;
}

/** @param picture the camera delivers. @param open no menu covers the game. */
export function useMatch(services: Services, mode: PlayMode, picture: boolean, open: boolean): Match {
  const [hud] = useState(() => new HudStore());
  const [session, setSession] = useState<MatchSession | null>(null);

  useEffect(() => {
    let created: MatchSession | null = null;
    let gone = false;
    const create = (reducedMotion: boolean): void => {
      if (gone) return;
      created = new MatchSession(services, hud, { mode, reducedMotion });
      setSession(created);
    };
    AccessibilityInfo.isReduceMotionEnabled().then(create, () => create(false));
    return () => {
      gone = true;
      created?.stop();
    };
  }, [services, hud, mode]);

  useEffect(() => {
    if (!session) return;
    // Straight to the session: React may not render any more once the app is in the background.
    const sub = AppState.addEventListener('change', (state) => session.setRun({ front: state === 'active' }));
    return () => sub.remove();
  }, [session]);

  useLayoutEffect(() => session?.setRun({ picture, open }), [session, picture, open]);

  return { hud, session };
}

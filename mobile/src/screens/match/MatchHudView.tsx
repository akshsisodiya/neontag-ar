// All parts of the HUD in their places, and the one view that takes the fingers (TouchPad).

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { NeonTagEdges } from '../../../modules/neontag-native/src';
import type { MatchSession } from '../../app/matchSession';
import { firstPicturesReady, onGraphicsStatus } from '../../draw/matchGraphics';
import { Waiting } from '../../ui/ArStage';
import { useHud } from '../../app/hudStore';
import { edgePlaces, hudLayout, isLow, topPanels, type Insets } from './layout';
import { ActionButtons, Ask, Banner, Clock, ExitButton, Feed, FireButton, MenuButton, MotionChip, Notices, Ping, Status, WeaponPanel, askedName, type Actions } from './parts';
import { TouchPad } from './TouchPad';

interface MatchHudViewProps {
  session: MatchSession;
  w: number;
  h: number;
  insets: Insets;
  leftHanded: boolean;
  /** Nothing covers the HUD: the edges under the thumbs belong to the game. */
  open: boolean;
  /** Must keep its identity. */
  onMenu(): void;
  /** Practice: straight back to Home. Must keep its identity. */
  onExit?: () => void;
}

/** Then a plain barrel stands in for a gun whose pictures are still not there. */
const PICTURES_WAIT_MS = 4000;

/** The screen renders anew with every message of the room, the parts only when their own text changes. */
export const MatchHudView = memo(function MatchHudView({ session, w, h, insets, leftHanded, open, onMenu, onExit }: MatchHudViewProps) {
  const { hud } = session;
  const { top, bottom, left, right } = insets;
  const layout = useMemo(() => hudLayout(w, h, { top, bottom, left, right }, leftHanded), [w, h, top, bottom, left, right, leftHanded]);
  const [shown, setShown] = useState(false);
  const playable = useRef(false);
  playable.current = shown;
  const pad = useMemo(
    () =>
      new TouchPad({
        fire: (down) => session.fire(down),
        press: (id) => (id === 'menu' ? onMenu() : id === 'exit' ? onExit?.() : session.press(id)),
        light: (id) => {
          hud.set('pressed', id);
          hud.flush();
        },
        shown: (id) => {
          const { motion, view } = hud.state;
          if (!playable.current && id !== 'menu' && id !== 'exit') return false;
          if (id === 'motion') return motion.chip !== null && !motion.chipMuted;
          if (id === 'exit') return onExit !== undefined;
          return id !== 'dismiss' || (view !== null && askedName(view) !== '');
        },
      }),
    [session, hud, onMenu, onExit],
  );
  useLayoutEffect(() => {
    session.releaseTouches = () => pad.release();
    return () => {
      pad.release();
      session.releaseTouches = () => undefined;
    };
  }, [session, pad]);
  useLayoutEffect(() => {
    // The buttons moved away from under the fingers.
    if (pad.layout) pad.release();
    pad.layout = layout;
  }, [pad, layout]);
  useEffect(() => {
    if (!open) return;
    NeonTagEdges.protect(edgePlaces(layout, w));
    return () => NeonTagEdges.protect([]);
  }, [layout, w, open]);

  const actions = useMemo<Actions>(
    () => ({
      fire: () => {
        session.fire(true);
        session.fire(false);
      },
      press: (id) => session.press(id),
    }),
    [session],
  );
  const { controls } = layout;
  const match = useHud(hud, (s) => s.view !== null && s.view.practice === null);
  const timer = useHud(hud, (s) => s.view !== null && s.view.timerMs !== null);
  const teams = useHud(hud, (s) => (s.view?.teamPoints ?? s.view?.teamScores ?? null) !== null);
  const lost = useHud(hud, (s) => s.view?.connectionLost === true);
  useEffect(() => session.setPanels(topPanels(layout, match, timer, teams, lost)), [session, layout, match, timer, teams, lost]);

  // Starting takes a while on slow phones: a message instead of an empty health bar and a FIRE button without a gun. Once shown, the HUD
  // stays.
  const known = useHud(hud, (s) => s.view !== null);
  const pictures = useSyncExternalStore(onGraphicsStatus, firstPicturesReady);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PICTURES_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (known && (pictures || late) && !shown) setShown(true);
  useEffect(() => {
    if (shown) session.showWeapon();
  }, [session, shown]);
  const leave = (
    <>
      <MenuButton hud={hud} rect={controls.menu} onActivate={onMenu} />
      {onExit ? <ExitButton hud={hud} rect={controls.exit} onActivate={onExit} /> : null}
    </>
  );
  if (!shown) {
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="box-only" collapsable={false} onTouchStart={pad.start} onTouchEnd={pad.end} onTouchCancel={pad.end} testID="hud-waiting">
        <Waiting title="Getting ready…" />
        {leave}
      </View>
    );
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-only" collapsable={false} onTouchStart={pad.start} onTouchEnd={pad.end} onTouchCancel={pad.end} testID="hud">
      <Status hud={hud} rect={layout.status} practice={layout.practice} />
      <Clock hud={hud} rect={layout.clock} />
      {leave}
      <MotionChip hud={hud} rect={controls.motion} onActivate={() => session.press('motion')} />
      <Notices hud={hud} rect={layout.notices} end={leftHanded} />
      <Ping hud={hud} rect={layout.ping} />
      <Feed hud={hud} rect={layout.feed} />
      <Ask hud={hud} rect={layout.ask} no={controls.dismiss} onNo={() => session.press('dismiss')} />
      <WeaponPanel hud={hud} rect={layout.weapon} low={isLow(h)} />
      <ActionButtons hud={hud} scope={controls.scope} reload={controls.reload} change={controls.switch} actions={actions} />
      <FireButton hud={hud} rect={controls.fire} actions={actions} />
      {/* Last: the countdown and the panel of a player who is out lie over the buttons. */}
      <Banner hud={hud} w={w} h={h} />
    </View>
  );
});

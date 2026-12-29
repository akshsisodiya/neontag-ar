// All parts of the HUD in their places, and the one view that takes the fingers (TouchPad).

import { memo, useLayoutEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { MatchSession } from '../../app/matchSession';
import { hudLayout, type Insets } from './layout';
import { ActionButtons, Ask, Banner, Clock, Feed, FireButton, MenuButton, MotionChip, Notices, Ping, Status, TiltHint, WeaponPanel, askedName, type Actions } from './parts';
import { TouchPad } from './TouchPad';

interface MatchHudViewProps {
  session: MatchSession;
  w: number;
  h: number;
  insets: Insets;
  leftHanded: boolean;
  /** Must keep its identity. */
  onMenu(): void;
}

/** The screen renders anew with every message of the room, the parts only when their own text changes. */
export const MatchHudView = memo(function MatchHudView({ session, w, h, insets, leftHanded, onMenu }: MatchHudViewProps) {
  const { hud } = session;
  const { top, bottom, left, right } = insets;
  const layout = useMemo(() => hudLayout(w, h, { top, bottom, left, right }, leftHanded), [w, h, top, bottom, left, right, leftHanded]);
  const pad = useMemo(
    () =>
      new TouchPad({
        fire: (down) => session.fire(down),
        press: (id) => (id === 'menu' ? onMenu() : session.press(id)),
        shown: (id) => {
          const { motion, view } = hud.state;
          if (id === 'motion') return motion.chip !== null && !motion.chipMuted;
          return id !== 'dismiss' || (view !== null && askedName(view) !== '');
        },
      }),
    [session, hud, onMenu],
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
  return (
    <View style={StyleSheet.absoluteFill} collapsable={false} onTouchStart={pad.start} onTouchEnd={pad.end} onTouchCancel={pad.end} testID="hud">
      <Status hud={hud} rect={layout.status} />
      <Clock hud={hud} rect={layout.clock} />
      <MenuButton rect={controls.menu} onActivate={onMenu} />
      <MotionChip hud={hud} rect={controls.motion} onActivate={() => session.press('motion')} />
      <Notices hud={hud} rect={layout.notices} end={leftHanded} />
      <Ping hud={hud} rect={layout.ping} />
      <Feed hud={hud} rect={layout.feed} />
      <TiltHint hud={hud} rect={layout.hint} />
      <Banner hud={hud} />
      <Ask hud={hud} rect={layout.ask} no={controls.dismiss} onNo={() => session.press('dismiss')} />
      <WeaponPanel hud={hud} rect={layout.weapon} />
      <ActionButtons hud={hud} scope={controls.scope} reload={controls.reload} change={controls.switch} actions={actions} />
      <FireButton hud={hud} rect={controls.fire} actions={actions} />
    </View>
  );
});

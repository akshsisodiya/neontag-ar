import { useSyncExternalStore } from 'react';
import { color } from '../theme/tokens';
import { LiveText } from '../ui/components';
import { graphicsStatus, onGraphicsStatus } from './matchGraphics';

/** Says whether the guns and effects of a match are there, and if not, why. */
export function GraphicsNote() {
  const { state, text } = useSyncExternalStore(onGraphicsStatus, graphicsStatus);
  const bad = state === 'incomplete' || state === 'broken';
  return (
    <LiveText variant="note" style={bad && { color: color.danger }} spoken={bad ? text : null} testID="graphics-note">
      {text}
    </LiveText>
  );
}

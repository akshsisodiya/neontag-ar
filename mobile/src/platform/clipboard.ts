// React Native still carries its clipboard, but reading it from the package's index warns. One text is all the app copies.

import { Clipboard } from 'react-native';

/** False: the phone refused. */
export function copyText(text: string): boolean {
  try {
    Clipboard.setString(text);
    return true;
  } catch (e) {
    console.warn('Copying failed', e);
    return false;
  }
}

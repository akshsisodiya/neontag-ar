import { Easing } from 'react-native';

/** When somebody joins or leaves, everybody glides to the new place. The drawing and the words use the same time and curve. */
export const GLIDE_MS = 350;
export const glide = Easing.bezier(0.25, 0.1, 0.25, 1);

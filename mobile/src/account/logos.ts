import type { ImageSourcePropType } from 'react-native';
import type { AuthProvider } from '../logic';

/** Official files only (assets/signin/README.md). Apple's is missing so far; then: require('../../assets/signin/apple-logo-text-black.png'). */
export const LOGOS: Readonly<Record<AuthProvider, ImageSourcePropType | null>> = {
  apple: null,
  google: require('../../assets/signin/google-g.png') as ImageSourcePropType,
};

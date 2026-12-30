// 'react-native' in the preview: React Native Web and the few things it does not have.

import * as Web from 'react-native-web';

// The app asks for a picture's address the way Metro's asset registry works. In the preview a picture is { uri, width, height } already.
interface Picture { uri: string; width: number; height: number }
Object.assign(Web.Image, { resolveAssetSource: (s: Picture) => ({ ...s, scale: 1 }) });

// eslint-style re-export: named imports of the app are resolved from here.
export * from 'react-native-web';
export const TurboModuleRegistry = { get: () => null, getEnforcing: (name: string) => { throw new Error(`no native module ${name} in the preview`); } };
export const codegenNativeComponent = () => () => null;
export const TextInput = Web.TextInput;

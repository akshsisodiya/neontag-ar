// CONTRACT FILE: native camera preview (docs/design/native-app.md, "Preview"). Shows the camera that
// NeonTagVision.startCamera() runs; it does not start one itself.

import type { CodegenTypes, HostComponent, ViewProps } from 'react-native';
import { codegenNativeComponent } from 'react-native';

export interface NativeProps extends ViewProps {
  /** Digital zoom around the centre of the view (1 = none). */
  zoom?: CodegenTypes.WithDefault<CodegenTypes.Float, 1>;
}

export default codegenNativeComponent<NativeProps>('NeonTagCameraPreview') as HostComponent<NativeProps>;

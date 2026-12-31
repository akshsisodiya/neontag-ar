import { pictureUri } from './pictures';
import type { SkiaModule } from './skia';

/** The library reports only some failures on Android: a picture that is not in the app would be waited for without end. */
const READ_TIMEOUT_MS = 15_000;

type Data = Awaited<ReturnType<SkiaModule['Skia']['Data']['fromURI']>>;

/** The bytes of a picture file of the app. */
export function readPicture(skia: SkiaModule, asset: number): Promise<Data> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('the file cannot be read'));
    }, READ_TIMEOUT_MS);
    const done = (): void => clearTimeout(timer);
    skia.Skia.Data.fromURI(pictureUri(asset)).then(
      (data) => {
        done();
        if (late) data.dispose();
        else resolve(data);
      },
      (e: unknown) => {
        done();
        reject(e);
      },
    );
  });
}

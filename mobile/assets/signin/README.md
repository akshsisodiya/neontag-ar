# Logos on the sign-in buttons

Only official files, never drawn, recoloured or cropped. Used by `src/account/logos.ts`. The web app's copies: `client/src/assets/signin/`.

| File | State |
|---|---|
| `google-g.png` (18 dp: `@1.5x`, `@2x`, `@3x`) | Google's own: `googleg_standard_color_18.png` of `com.google.android.gms:play-services-base:18.11.1` (dl.google.com), from `drawable-mdpi`, `-hdpi`, `-xhdpi`, `-xxhdpi`, unchanged |
| `apple-logo-text-black.png` (44 dp high: `@2x`, `@3x`) | **MISSING.** The black "Logo and Text" file from Apple Design Resources → Sign in with Apple (https://developer.apple.com/design/resources/). Apple's download host was closed where this was built |

Put Apple's file here, then set `apple` in `src/account/logos.ts`. **Do not switch on sign-in before that**: until then the button shows only its
words, which Apple's rules do not allow.

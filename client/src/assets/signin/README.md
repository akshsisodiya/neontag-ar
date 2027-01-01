# Logos on the sign-in buttons

Only official files, never drawn, recoloured or cropped. `client/src/ui/accountSheet.ts` uses them.

| File | State |
|---|---|
| `google-g.png` | Google's own: `res/drawable-xxhdpi-v4/googleg_standard_color_18.png` of `com.google.android.gms:play-services-base:18.11.1` (dl.google.com), unchanged, 54 px = 18 px at 3x. SHA-256 `549a81cda776769840f37f184d34eb673ff9e5c0671c67172818e91273753e1a` |
| `apple-logo-text-black.svg` | **MISSING.** The black "Logo and Text" file from Apple Design Resources → Sign in with Apple (https://developer.apple.com/design/resources/). Apple's download host was closed where this was built |

Put Apple's file here under exactly that name and build: the button then shows it as high as the button, as Apple asks. **Do not switch on
sign-in before that**: until then the button shows only its words, which Apple's rules do not allow.

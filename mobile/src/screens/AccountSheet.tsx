// "Your account" (ADR-0059): the sign-in buttons for a guest, the profile for somebody signed in (client/src/ui/accountSheet.ts).
//
// Buttons: both the same size, Apple first, both visible without scrolling. Apple's rules: white on a dark page, title 43% of the height,
// logo file as high as the button. Google's: the coloured G on white, line #747775, text #1F1F1F. Logos: assets/signin/README.md.

import { ActivityIndicator, Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { LOGOS } from '../account/logos';
import { lobbyPictures } from '../draw/lobbyPictures';
import {
  ACCOUNT_TITLE,
  DELETE_LABEL,
  DOWN_TEXT,
  LOOKS,
  SAME_BUTTON_TEXT,
  SAVED_TEXT,
  SIGN_IN_WHY,
  SIGN_OUT_LABEL,
  UNSAVED_TEXT,
  loadSavedSignature,
  signInLabel,
  signedInText,
  type AccountView,
  type AuthProvider,
} from '../logic';
import { PRIVACY_URL } from '../platform/server';
import { color, font, radius } from '../theme/tokens';
import { Button, LiveText, T, TARGET } from '../ui/components';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Figure } from './lobby/Figure';

/** The quiet word beside "Callsign" and the row in Settings; null: nothing to show. */
export function accountEntry(view: AccountView): { label: string; detail: string } | null {
  if (view.kind === 'none') return null;
  return view.kind === 'sign-in' ? { label: 'Sign in', detail: 'Keeps your callsign and character' } : { label: ACCOUNT_TITLE, detail: signedInText(view.provider) };
}

export function AccountSheet() {
  const app = useApp();
  const view = app.accountView;
  return (
    <Sheet title={ACCOUNT_TITLE} onClose={() => app.closeAccount()} bodyStyle={styles.body} testID="account-sheet">
      {view.kind === 'sign-in' ? <SignIn providers={view.providers} /> : view.kind === 'profile' ? <Profile view={view} /> : <T variant="note">{DOWN_TEXT}</T>}
    </Sheet>
  );
}

function SignIn({ providers }: { providers: readonly AuthProvider[] }) {
  const app = useApp();
  const { signingIn } = app.services.account;
  const openPrivacy = (): void => void Linking.openURL(PRIVACY_URL).catch(() => app.showToast(`Open ${PRIVACY_URL} in your browser`));
  return (
    <>
      <T>{SIGN_IN_WHY}</T>
      <View style={styles.providers}>
        {providers.map((p) => (
          <ProviderButton key={p} provider={p} busy={signingIn === p} disabled={signingIn !== null} onPress={() => app.signIn(p)} />
        ))}
      </View>
      <View style={styles.small}>
        {providers.length > 1 ? (
          <T variant="note" style={styles.same}>
            {SAME_BUTTON_TEXT}
          </T>
        ) : null}
        <Pressable accessibilityRole="link" onPress={openPrivacy} hitSlop={8} testID="account-privacy" style={styles.privacy}>
          <T variant="aside" style={styles.privacyText}>
            Privacy
          </T>
        </Pressable>
      </View>
    </>
  );
}

/** Colours, letters and logos are Apple's and Google's, not ours. */
function ProviderButton({ provider, busy, disabled, onPress }: { provider: AuthProvider; busy: boolean; disabled: boolean; onPress(): void }) {
  const logo = LOGOS[provider];
  const apple = provider === 'apple';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={signInLabel(provider)}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      testID={`account-${provider}`}
      style={({ pressed }) => [styles.provider, !apple && styles.google, pressed && styles.providerPressed, disabled && !busy && styles.off]}>
      {busy ? <ActivityIndicator size="small" color="#1f1f1f" /> : logo ? <Image source={logo} style={apple ? styles.appleLogo : styles.googleLogo} /> : null}
      <Text allowFontScaling={false} numberOfLines={1} style={[styles.providerText, !apple && styles.googleText]}>
        {signInLabel(provider)}
      </Text>
    </Pressable>
  );
}

function Profile({ view }: { view: Extract<AccountView, { kind: 'profile' }> }) {
  const app = useApp();
  const { settings, storage } = app.services;
  const { look } = settings;
  const busy = app.accountBusy;
  return (
    <>
      <View style={styles.me}>
        <View style={styles.face} accessible accessibilityRole="image" accessibilityLabel={look === null ? 'No character yet' : `Your character: ${LOOKS[look]?.name ?? ''}`}>
          {/* No character picked yet: the grey figure, as in the lobby before a scan. */}
          <View style={styles.figure}>
            <Figure pictures={lobbyPictures()} look={look ?? 0} scanned={look !== null} pose="idle" swatch={loadSavedSignature(storage)?.swatch ?? null} />
          </View>
        </View>
        <View style={styles.words}>
          <T variant="heading" numberOfLines={1} testID="account-name">
            {settings.name.trim() || 'No callsign yet'}
          </T>
          <View style={styles.with}>
            <Icon name="check" size={15} ink={color.accent} />
            <T variant="button" style={styles.withText}>
              {signedInText(view.provider)}
            </T>
          </View>
          <LiveText variant="note" testID="account-note">
            {{ saved: SAVED_TEXT, unsaved: UNSAVED_TEXT, down: DOWN_TEXT }[view.note]}
          </LiveText>
        </View>
      </View>
      <View style={styles.actions}>
        <Button label={SIGN_OUT_LABEL} icon="exit" busy={busy === 'sign-out'} disabled={busy !== null} onPress={() => void app.signOut()} testID="account-sign-out" style={styles.action} />
        <Button
          label={busy === 'delete' ? 'Deleting…' : DELETE_LABEL}
          variant="danger"
          busy={busy === 'delete'}
          disabled={busy !== null}
          onPress={() => app.askDeleteAccount()}
          testID="account-delete"
          style={styles.action}
        />
      </View>
    </>
  );
}

const FIGURE_HEIGHT = 148;

const styles = StyleSheet.create({
  body: { gap: 14 },
  providers: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  provider: {
    flexGrow: 1,
    flexBasis: 228,
    height: TARGET,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: '#fff',
    backgroundColor: '#fff',
  },
  google: { borderColor: '#747775' },
  providerPressed: { backgroundColor: '#e9ecee' },
  off: { opacity: 0.45 },
  // The system's own font, as Apple asks: no family.
  providerText: { fontSize: 19, lineHeight: 24, fontWeight: '500', color: '#000' },
  googleText: { color: '#1f1f1f' },
  // Apple's file has its own margins: as high as the button, nothing cut.
  appleLogo: { height: TARGET, width: TARGET, marginVertical: -1, marginLeft: -12, marginRight: -10 },
  googleLogo: { width: 18, height: 18 },
  small: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  same: { flexShrink: 1 },
  privacy: { minHeight: 28, justifyContent: 'center' },
  privacyText: { color: color.text2, textDecorationLine: 'underline' },
  me: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  face: { width: 84, height: 94, overflow: 'hidden', borderRadius: 12, borderWidth: 1, borderColor: color.line2, backgroundColor: '#1c2226' },
  figure: { position: 'absolute', left: 0, right: 0, top: 2, height: FIGURE_HEIGHT },
  words: { flex: 1, gap: 5 },
  with: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  withText: { color: color.text2, fontFamily: font.medium },
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1 },
});

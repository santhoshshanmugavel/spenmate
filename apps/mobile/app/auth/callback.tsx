import { useEffect } from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { useAuth, checkOnboarding } from "@/lib/auth";
import { useTheme } from "@/lib/theme";

/**
 * Android OAuth callback route.
 *
 * On Android, expo-web-browser's openAuthSessionAsync fires a deep-link
 * intent (spencare://auth/callback?code=...) instead of returning the URL
 * inline. This route catches that intent, reads the PKCE verifier from
 * SecureStore (saved before the browser was opened), and completes the
 * code exchange.
 */
export default function GoogleCallback(): React.JSX.Element {
  const { code } = useLocalSearchParams<{ code?: string }>();
  const { completeGoogleOAuth } = useAuth();
  const router = useRouter();
  const t = useTheme();

  useEffect(() => {
    if (!code) {
      router.replace("/(auth)/sign-in");
      return;
    }
    completeGoogleOAuth(code)
      .then(async (result) => {
        if (result.cancelled) {
          // Verifier was already consumed by the inline exchange in signInWithGoogle —
          // the session is set; let ProtectedLayout decide where to send the user.
          router.replace("/(protected)/home");
        } else if (result.requiresMfa) {
          router.replace({
            pathname: "/(auth)/verify-mfa",
            params: { challengeToken: result.challengeToken },
          });
        } else {
          const dest = await checkOnboarding(result.accessToken);
          router.replace(dest === "incomplete" ? "/onboarding" : "/(protected)/home");
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[Spencare] Google OAuth callback failed:", msg);
        // If the inline exchange raced us and already set the session, going to home
        // is correct. If it failed too, ProtectedLayout redirects to sign-in anyway.
        router.replace("/(protected)/home");
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: t.background }}>
      <ActivityIndicator size="large" color={t.primary} />
    </View>
  );
}

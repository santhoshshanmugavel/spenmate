import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { router, Stack } from "expo-router";
import { useTheme, radius, spacing, typography, type Theme } from "@/lib/theme";
import { captureModule } from "@/lib/captureModule";

export default function CaptureSettingsScreen(): React.JSX.Element {
  const t = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);

  const [checking, setChecking] = useState(true);
  const [hasAccess, setHasAccess] = useState(false);
  const [opening, setOpening] = useState(false);

  const checkAccess = useCallback(async () => {
    setChecking(true);
    try {
      const granted = await captureModule.isNotificationAccessGranted();
      setHasAccess(granted);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => { void checkAccess(); }, [checkAccess]);

  const handleEnable = useCallback(async () => {
    setOpening(true);
    try {
      await captureModule.openNotificationListenerSettings();
      // Re-check after returning from settings; user may have toggled it
      await checkAccess();
    } finally {
      setOpening(false);
    }
  }, [checkAccess]);

  if (Platform.OS !== "android") {
    return (
      <>
        <Stack.Screen options={{ title: "Transaction Capture" }} />
        <View style={[styles.container, styles.center]}>
          <Text style={styles.meta}>Transaction capture is only available on Android.</Text>
        </View>
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: "Transaction Capture" }} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>

        {/* Status */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Status</Text>
          {checking ? (
            <ActivityIndicator color={t.primary} />
          ) : (
            <View style={styles.statusRow}>
              <View style={[styles.dot, hasAccess ? styles.dotOn : styles.dotOff]} />
              <Text style={styles.statusText}>
                {hasAccess ? "Notification access granted" : "Notification access not granted"}
              </Text>
            </View>
          )}
        </View>

        {/* Enable */}
        {!checking && !hasAccess && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Enable Capture</Text>
            <Text style={styles.meta}>
              Tap below to open Android Settings. Under "Notification access", enable Spencare to
              allow it to read the text of financial notifications from your bank apps.
            </Text>
            <TouchableOpacity
              style={[styles.primaryButton, opening && styles.primaryButtonDisabled]}
              onPress={handleEnable}
              disabled={opening}
              accessibilityRole="button"
              accessibilityLabel="Open notification access settings"
            >
              {opening ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.primaryButtonText}>Open Notification Access Settings</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.refreshButton}
              onPress={checkAccess}
              accessibilityRole="button"
              accessibilityLabel="Refresh access status"
            >
              <Text style={styles.refreshButtonText}>Refresh status</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Inbox shortcut */}
        {!checking && hasAccess && (
          <View style={styles.card}>
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={() => router.push("/(protected)/capture-inbox" as never)}
              accessibilityRole="button"
              accessibilityLabel="Open capture inbox"
            >
              <Text style={styles.primaryButtonText}>Review Captured Transactions</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Privacy explanation */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>How This Works</Text>
          <Text style={styles.meta}>
            When a financial app (such as your bank or payment app) posts a notification,
            Spencare reads its text to extract an amount and transaction direction.
          </Text>
          <Text style={styles.meta}>
            One-time passwords (OTPs) are detected and silently discarded on-device — they are
            never uploaded. Non-financial notifications are also silently ignored.
          </Text>
          <Text style={styles.meta}>
            Captured candidates appear in your Capture Inbox for review. Nothing is added to
            your accounts until you approve it there.
          </Text>
          <Text style={styles.meta}>
            This feature uses Android's Notification Access permission, not SMS permission. You
            can revoke it at any time in Android Settings → Apps → Special app access →
            Notification access.
          </Text>
        </View>

      </ScrollView>
    </>
  );
}

function makeStyles(t: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: t.background },
    center: { justifyContent: "center", alignItems: "center", flex: 1 },
    content: { padding: spacing.md, gap: spacing.md },
    card: {
      backgroundColor: t.card,
      borderRadius: radius.lg,
      padding: spacing.md,
      gap: spacing.sm,
    },
    sectionTitle: {
      fontSize: typography.size.xs,
      fontWeight: typography.weight.semibold,
      color: t.foregroundMuted,
      textTransform: "uppercase",
      letterSpacing: 0.5,
    },
    statusRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
    dot: { width: 8, height: 8, borderRadius: 4 },
    dotOn: { backgroundColor: t.income },
    dotOff: { backgroundColor: t.foregroundMuted },
    statusText: { fontSize: typography.size.base, color: t.foreground },
    meta: { fontSize: typography.size.sm, color: t.foregroundMuted, lineHeight: 20 },
    primaryButton: {
      backgroundColor: t.primary,
      borderRadius: radius.md,
      paddingVertical: spacing.sm,
      alignItems: "center",
    },
    primaryButtonDisabled: { opacity: 0.5 },
    primaryButtonText: { color: "#fff", fontWeight: typography.weight.semibold, fontSize: typography.size.base },
    refreshButton: { alignItems: "center", paddingVertical: spacing.xs },
    refreshButtonText: { color: t.primary, fontSize: typography.size.sm },
  });
}

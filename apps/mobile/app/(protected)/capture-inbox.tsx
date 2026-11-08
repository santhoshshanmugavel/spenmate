/**
 * Capture Review Inbox — ATC Phase 3.
 *
 * Shows pending capture_candidates (transactions detected from bank
 * notifications on the Android capture app) so the user can review,
 * edit and accept or dismiss each one.
 *
 * Navigation: accessible from the Transactions screen via the "Review
 * captured" banner, or directly via expo-router push.
 */

import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useAuth } from "@/lib/auth";
import { api, type AccountJSON, type CategoryJSON, type CaptureCandidateJSON } from "@/lib/api";
import { useTheme, radius, spacing, typography, type Theme } from "@/lib/theme";

// ── Money helpers ─────────────────────────────────────────────────────────────

function formatMoney(minor: number, currency = "INR"): string {
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  } catch {
    return `${currency} ${(minor / 100).toFixed(2)}`;
  }
}

function majorToMinor(s: string): number {
  const n = parseFloat(s.replace(/,/g, ""));
  return isNaN(n) || n <= 0 ? 0 : Math.round(n * 100);
}

function fmtDate(iso: string | null): string {
  if (!iso) return "Unknown date";
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

// ── Empty state ───────────────────────────────────────────────────────────────

function EmptyState({ t }: { t: Theme }) {
  const s = StyleSheet.create({
    wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.xl },
    icon: { fontSize: 40, marginBottom: spacing.md },
    title: { fontSize: typography.size.lg, fontWeight: typography.weight.semibold, color: t.foreground, textAlign: "center" },
    sub: { fontSize: typography.size.sm, color: t.foregroundMuted, textAlign: "center", marginTop: spacing.xs },
  });
  return (
    <View style={s.wrap}>
      <Text style={s.icon}>📭</Text>
      <Text style={s.title}>No pending captures</Text>
      <Text style={s.sub}>Bank notification transactions will appear here for you to review.</Text>
    </View>
  );
}

// ── Candidate list item ───────────────────────────────────────────────────────

function CandidateItem({
  candidate,
  onReview,
  t,
}: {
  candidate: CaptureCandidateJSON;
  onReview: (c: CaptureCandidateJSON) => void;
  t: Theme;
}) {
  const s = StyleSheet.create({
    row: {
      backgroundColor: t.card,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.sm,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    info: { flex: 1 },
    merchant: { fontSize: typography.size.base, fontWeight: typography.weight.semibold, color: t.foreground },
    meta: { fontSize: typography.size.sm, color: t.foregroundMuted, marginTop: 2 },
    amount: { fontSize: typography.size.base, fontWeight: typography.weight.semibold, color: t.foreground },
    badge: {
      fontSize: typography.size.xs,
      color: t.primary,
      backgroundColor: t.primarySubtle,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
      overflow: "hidden",
    },
  });

  const amountStr = candidate.amount_minor != null
    ? formatMoney(candidate.amount_minor, candidate.currency)
    : "Unknown amount";

  return (
    <Pressable style={s.row} onPress={() => onReview(candidate)} accessibilityRole="button">
      <View style={s.info}>
        <Text style={s.merchant} numberOfLines={1}>{candidate.merchant ?? "Unknown merchant"}</Text>
        <Text style={s.meta}>{fmtDate(candidate.occurred_at)}</Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <Text style={s.amount}>{amountStr}</Text>
        <Text style={s.badge}>{candidate.direction === "income" ? "Income" : "Expense"}</Text>
      </View>
    </Pressable>
  );
}

// ── Review modal ──────────────────────────────────────────────────────────────

function ReviewModal({
  candidate,
  accounts,
  categories,
  accessToken,
  onDone,
  onClose,
  t,
}: {
  candidate: CaptureCandidateJSON;
  accounts: AccountJSON[];
  categories: CategoryJSON[];
  accessToken: string;
  onDone: () => void;
  onClose: () => void;
  t: Theme;
}) {
  const currency = candidate.currency ?? "INR";
  const [direction, setDirection] = useState(candidate.direction ?? "expense");
  const [amountStr, setAmountStr] = useState(
    candidate.amount_minor != null ? (candidate.amount_minor / 100).toFixed(2) : "",
  );
  const [merchant, setMerchant] = useState(candidate.merchant ?? "");
  // occurred_at: seed from candidate if present, else today (Android parser rarely extracts dates)
  const [occurredAt, setOccurredAt] = useState(() =>
    candidate.occurred_at ? candidate.occurred_at.slice(0, 10) : new Date().toISOString().slice(0, 10),
  );
  const [accountId, setAccountId] = useState(candidate.account_id ?? "");
  const [categoryId, setCategoryId] = useState(candidate.category_id ?? "");
  const [loading, setLoading] = useState(false);

  const eligibleAccounts = accounts.filter((a) => {
    if (a.is_archived) return false;
    if (direction === "income") return ["bank", "cash"].includes(a.type);
    return ["bank", "cash", "credit_card"].includes(a.type);
  });

  async function handleAccept() {
    const minor = majorToMinor(amountStr);
    if (!minor) { Alert.alert("Enter a valid amount."); return; }
    if (!accountId) { Alert.alert("Select an account."); return; }
    if (!categoryId) { Alert.alert("Select a category."); return; }
    const parsedDate = new Date(occurredAt);
    if (isNaN(parsedDate.getTime())) { Alert.alert("Enter a valid date (YYYY-MM-DD)."); return; }
    setLoading(true);
    try {
      await api.editCaptureCandidate(
        candidate.id,
        {
          direction,
          amount_minor: minor,
          occurred_at: parsedDate.toISOString(),
          merchant: merchant || null,
          account_id: accountId,
          category_id: categoryId,
        },
        accessToken,
      );
      await api.acceptCaptureCandidate(candidate.id, accessToken);
      onDone();
    } catch (e) {
      Alert.alert("Error", e instanceof Error ? e.message : "Failed to save transaction.");
    } finally {
      setLoading(false);
    }
  }

  async function handleDismiss() {
    setLoading(true);
    try {
      await api.dismissCaptureCandidate(candidate.id, accessToken);
      onDone();
    } catch (e) {
      Alert.alert("Error", e instanceof Error ? e.message : "Failed to dismiss.");
    } finally {
      setLoading(false);
    }
  }

  const s = StyleSheet.create({
    overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
    sheet: {
      backgroundColor: t.background,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      padding: spacing.lg,
      paddingBottom: spacing.xl,
      maxHeight: "90%" as const,
    },
    title: { fontSize: typography.size.lg, fontWeight: typography.weight.bold, color: t.foreground, marginBottom: spacing.md },
    label: { fontSize: typography.size.sm, color: t.foregroundMuted, marginBottom: 4, marginTop: spacing.sm },
    input: {
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      padding: spacing.sm,
      color: t.foreground,
      backgroundColor: t.card,
      fontSize: typography.size.base,
    },
    segRow: { flexDirection: "row" as const, gap: spacing.xs, marginBottom: spacing.xs },
    selectRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: spacing.xs },
    btnPrimary: {
      backgroundColor: t.primary,
      borderRadius: radius.md,
      padding: spacing.md,
      alignItems: "center" as const,
      marginTop: spacing.lg,
    },
    btnSecondary: {
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      padding: spacing.md,
      alignItems: "center" as const,
      marginTop: spacing.sm,
    },
    btnLabel: { fontSize: typography.size.base, fontWeight: typography.weight.semibold, color: "#fff" },
    btnLabelSec: { fontSize: typography.size.base, color: t.foregroundMuted },
  });

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <Pressable onPress={() => {}} style={s.sheet}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={s.title}>Review captured transaction</Text>

            <Text style={s.label}>Type</Text>
            <View style={s.segRow}>
              {["expense", "income"].map((d) => (
                <TouchableOpacity
                  key={d}
                  style={{
                    flex: 1,
                    padding: spacing.sm,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: direction === d ? t.primary : t.border,
                    backgroundColor: direction === d ? t.primarySubtle : t.card,
                    alignItems: "center",
                  }}
                  onPress={() => { setDirection(d); setAccountId(""); }}
                >
                  <Text style={{
                    fontSize: typography.size.sm,
                    fontWeight: typography.weight.medium,
                    color: direction === d ? t.primary : t.foregroundMuted,
                  }}>{d === "expense" ? "Expense" : "Income"}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={s.label}>Amount ({currency})</Text>
            <TextInput
              style={s.input}
              keyboardType="decimal-pad"
              value={amountStr}
              onChangeText={setAmountStr}
              placeholder="0.00"
              placeholderTextColor={t.foregroundSubtle}
            />

            <Text style={s.label}>Merchant (optional)</Text>
            <TextInput
              style={s.input}
              value={merchant}
              onChangeText={setMerchant}
              placeholder="Merchant name"
              placeholderTextColor={t.foregroundSubtle}
            />

            <Text style={s.label}>Date (YYYY-MM-DD)</Text>
            <TextInput
              style={s.input}
              value={occurredAt}
              onChangeText={setOccurredAt}
              placeholder="2026-01-01"
              placeholderTextColor={t.foregroundSubtle}
              keyboardType="numbers-and-punctuation"
            />
            {candidate.date_source == null && (
              <Text style={{ fontSize: typography.size.xs, color: t.warning, marginTop: 4 }}>
                Date not found in notification — please verify before confirming.
              </Text>
            )}

            <Text style={s.label}>Account</Text>
            <View style={s.selectRow}>
              {eligibleAccounts.map((a) => (
                <TouchableOpacity
                  key={a.id}
                  style={{
                    paddingHorizontal: spacing.sm,
                    paddingVertical: 6,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderColor: accountId === a.id ? t.primary : t.border,
                    backgroundColor: accountId === a.id ? t.primarySubtle : t.card,
                  }}
                  onPress={() => setAccountId(a.id)}
                >
                  <Text style={{ fontSize: typography.size.sm, color: accountId === a.id ? t.primary : t.foregroundMuted }}>{a.name}</Text>
                </TouchableOpacity>
              ))}
              {eligibleAccounts.length === 0 && (
                <Text style={{ color: t.foregroundMuted, fontSize: typography.size.sm }}>No eligible accounts</Text>
              )}
            </View>

            <Text style={s.label}>Category</Text>
            <View style={s.selectRow}>
              {categories.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={{
                    paddingHorizontal: spacing.sm,
                    paddingVertical: 6,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderColor: categoryId === c.id ? t.primary : t.border,
                    backgroundColor: categoryId === c.id ? t.primarySubtle : t.card,
                  }}
                  onPress={() => setCategoryId(c.id)}
                >
                  <Text style={{ fontSize: typography.size.sm, color: categoryId === c.id ? t.primary : t.foregroundMuted }}>{c.icon ? `${c.icon} ` : ""}{c.name}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity style={s.btnPrimary} onPress={handleAccept} disabled={loading}>
              {loading ? <ActivityIndicator color="#fff" /> : <Text style={s.btnLabel}>Add to transactions</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={s.btnSecondary} onPress={handleDismiss} disabled={loading}>
              <Text style={s.btnLabelSec}>Dismiss</Text>
            </TouchableOpacity>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function CaptureInboxScreen(): React.JSX.Element {
  const { session } = useAuth();
  const router = useRouter();
  const t = useTheme();

  const [candidates, setCandidates] = useState<CaptureCandidateJSON[]>([]);
  const [accounts, setAccounts] = useState<AccountJSON[]>([]);
  const [categories, setCategories] = useState<CategoryJSON[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<CaptureCandidateJSON | null>(null);

  const load = useCallback(async () => {
    if (!session?.accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [cRes, aRes, catRes] = await Promise.all([
        api.listCaptureCandidates(session.accessToken),
        api.getAccounts(session.accessToken),
        api.getCategories(session.accessToken),
      ]);
      setCandidates(cRes.candidates);
      setAccounts(aRes.accounts);
      setCategories(catRes.categories);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setLoadError(
        msg === "Network request failed" || msg === "Failed to fetch"
          ? "Could not connect to Spencare. Check your connection and try again."
          : msg || "Could not load. Check your connection and try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [session?.accessToken]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const s = StyleSheet.create({
    container: { flex: 1, backgroundColor: t.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.xl,
      paddingBottom: spacing.md,
      gap: spacing.sm,
    },
    backBtn: { padding: 4 },
    backLabel: { fontSize: typography.size.lg, color: t.primary },
    title: { fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: t.foreground, flex: 1 },
    list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
    countLabel: { fontSize: typography.size.sm, color: t.foregroundMuted, marginBottom: spacing.sm },
  });

  return (
    <View style={s.container}>
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => router.back()}>
          <Text style={s.backLabel}>‹</Text>
        </TouchableOpacity>
        <Text style={s.title}>Captured transactions</Text>
      </View>

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={t.primary} />
        </View>
      ) : loadError ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.xl }}>
          <Text style={{ color: t.destructive, fontSize: typography.size.sm, textAlign: "center" }}>{loadError}</Text>
          <TouchableOpacity style={{ marginTop: spacing.md }} onPress={() => void load()}>
            <Text style={{ color: t.primary, fontSize: typography.size.sm }}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : candidates.length === 0 ? (
        <EmptyState t={t} />
      ) : (
        <FlatList
          data={candidates}
          keyExtractor={(c) => c.id}
          contentContainerStyle={s.list}
          ListHeaderComponent={
            <Text style={s.countLabel}>
              {candidates.length === 1 ? "1 transaction" : `${candidates.length} transactions`} awaiting review
            </Text>
          }
          renderItem={({ item }) => (
            <CandidateItem candidate={item} onReview={setSelected} t={t} />
          )}
        />
      )}

      {selected && session?.accessToken && (
        <ReviewModal
          candidate={selected}
          accounts={accounts}
          categories={categories}
          accessToken={session.accessToken}
          t={t}
          onDone={() => {
            setSelected(null);
            void load();
          }}
          onClose={() => setSelected(null)}
        />
      )}
    </View>
  );
}

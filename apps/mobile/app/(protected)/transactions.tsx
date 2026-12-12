import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useAuth } from "../../lib/auth";
import {
  api,
  type AccountJSON,
  type CategoryJSON,
  type TransactionJSON,
  type TransactionItemJSON,
  type TransactionDetailsJSON,
} from "../../lib/api";
import { radius, spacing, typography, type Theme, useTheme } from "../../lib/theme";

// ── Money helpers ─────────────────────────────────────────────────────────────

function minorToMajor(minor: number): number {
  return minor / 100;
}

function formatMoney(minor: number, currency = "INR"): string {
  const major = minorToMajor(Math.abs(minor));
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

function majorToMinor(major: string): number {
  const n = parseFloat(major.replace(/,/g, ""));
  if (isNaN(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function toLocalDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function groupKey(iso: string): string {
  const d = new Date(iso);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function todayISO(): string {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function makeItemizedStyles(t: Theme) {
  return StyleSheet.create({
    toggle: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      backgroundColor: t.card,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: spacing.md,
      marginBottom: spacing.md,
    },
    toggleActive: { borderColor: t.primary, backgroundColor: t.primarySubtle },
    toggleText: { color: t.foreground, fontSize: typography.size.base, fontWeight: typography.weight.semibold },
    section: {
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.backgroundSubtle,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.lg,
      gap: spacing.md,
    },
    itemCard: {
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.card,
      borderRadius: radius.md,
      padding: spacing.md,
      gap: spacing.sm,
    },
    itemInput: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: t.card,
      color: t.foreground,
      fontSize: typography.size.base,
    },
    fieldLabel: {
      color: t.foreground,
      fontSize: typography.size.sm,
      fontWeight: typography.weight.medium,
      marginBottom: spacing.xs,
    },
    itemTitle: { color: t.foreground, fontSize: typography.size.md, fontWeight: typography.weight.semibold },
    muted: { color: t.foregroundMuted, fontSize: typography.size.xs },
    primaryButton: {
      minHeight: 48,
      borderRadius: radius.md,
      backgroundColor: t.primary,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: spacing.md,
    },
    primaryButtonText: { color: t.primaryForeground, fontSize: typography.size.sm, fontWeight: typography.weight.semibold },
    categoryOption: {
      minHeight: 48,
      justifyContent: "center",
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.separator,
      paddingHorizontal: spacing.sm,
    },
    error: { color: t.destructive, fontSize: typography.size.xs },
  });
}

// ── Type helpers ──────────────────────────────────────────────────────────────

function typeLabel(t: TransactionJSON["type"]): string {
  switch (t) {
    case "income": return "Income";
    case "expense": return "Expense";
    case "transfer": return "Transfer";
    case "goal_contribution": return "Goal deposit";
    case "goal_withdrawal": return "Goal withdrawal";
  }
}

export function isCredit(t: TransactionJSON): boolean {
  return t.type === "income" || t.type === "goal_withdrawal";
}

// ── Grouping ──────────────────────────────────────────────────────────────────

interface GroupedSection {
  date: string;
  label: string;
  items: TransactionJSON[];
}

export function buildSections(transactions: TransactionJSON[]): GroupedSection[] {
  const map = new Map<string, TransactionJSON[]>();
  for (const t of transactions) {
    const key = groupKey(t.occurred_at);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(t);
  }
  return Array.from(map.entries()).map(([date, items]) => ({
    date,
    label: toLocalDate(items[0].occurred_at),
    items,
  }));
}

type ListItem =
  | { type: "header"; label: string }
  | { type: "row"; transaction: TransactionJSON };

function flatten(sections: GroupedSection[]): ListItem[] {
  const result: ListItem[] = [];
  for (const s of sections) {
    result.push({ type: "header", label: s.label });
    for (const t of s.items) result.push({ type: "row", transaction: t });
  }
  return result;
}

// ── Filter types and helpers ──────────────────────────────────────────────────

/**
 * Validates a YYYY-MM-DD string is both well-formed and a real calendar date.
 * JavaScript's Date constructor silently rolls over impossible dates (e.g.
 * 2026-02-30 → Mar 2), so we verify the output date matches the input.
 */
export function isValidCalendarDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  if (isNaN(d.getTime())) return false;
  return d.toISOString().startsWith(s);
}

export type DateFilterMode = "all" | "this_month" | "last_month" | "custom";

export interface ActiveFilters {
  accountId: string | null;
  categoryId: string | null;
  dateMode: DateFilterMode;
  from: string;
  to: string;
}

export const DEFAULT_FILTERS: ActiveFilters = {
  accountId: null,
  categoryId: null,
  dateMode: "all",
  from: "",
  to: "",
};

/** Returns the first day of the current local month as YYYY-MM-DD. */
function currentMonthStart(): string {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    "01",
  ].join("-");
}

/** Returns the last day of the current local month as YYYY-MM-DD. */
function currentMonthEnd(): string {
  const d = new Date();
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return [
    last.getFullYear(),
    String(last.getMonth() + 1).padStart(2, "0"),
    String(last.getDate()).padStart(2, "0"),
  ].join("-");
}

/** Returns the first day of the previous local month as YYYY-MM-DD. */
function prevMonthStart(): string {
  const d = new Date();
  const first = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return [
    first.getFullYear(),
    String(first.getMonth() + 1).padStart(2, "0"),
    "01",
  ].join("-");
}

/** Returns the last day of the previous local month as YYYY-MM-DD. */
function prevMonthEnd(): string {
  const d = new Date();
  const last = new Date(d.getFullYear(), d.getMonth(), 0);
  return [
    last.getFullYear(),
    String(last.getMonth() + 1).padStart(2, "0"),
    String(last.getDate()).padStart(2, "0"),
  ].join("-");
}

/** Resolves a DateFilterMode to the `from`/`to` API params. */
export function getDateRange(
  mode: DateFilterMode,
  from: string,
  to: string,
): { from?: string; to?: string } {
  if (mode === "all") return {};
  if (mode === "this_month") return { from: currentMonthStart(), to: currentMonthEnd() };
  if (mode === "last_month") return { from: prevMonthStart(), to: prevMonthEnd() };
  // custom — only set bounds that are non-empty
  return { from: from || undefined, to: to || undefined };
}

/** Human-readable label for the active date filter chip. */
export function dateFilterLabel(mode: DateFilterMode, from: string, to: string): string {
  if (mode === "all") return "All dates";
  if (mode === "this_month") return "This month";
  if (mode === "last_month") return "Last month";
  if (from && to) return `${from} – ${to}`;
  if (from) return `From ${from}`;
  if (to) return `To ${to}`;
  return "Custom";
}

/** Number of non-default (active) filter dimensions. */
export function countActiveFilters(f: ActiveFilters): number {
  let n = 0;
  if (f.accountId !== null) n++;
  if (f.categoryId !== null) n++;
  if (f.dateMode !== "all") n++;
  return n;
}

// ── TransactionRow ────────────────────────────────────────────────────────────

function TransactionRow({
  transaction,
  privacyMode,
  onPress,
  onEdit,
  onDelete,
}: {
  transaction: TransactionJSON;
  privacyMode: boolean;
  onPress: (t: TransactionJSON) => void;
  onEdit: (t: TransactionJSON) => void;
  onDelete: (t: TransactionJSON) => void;
}) {
  const credit = isCredit(transaction);
  const label = transaction.merchant ?? transaction.item_name ?? typeLabel(transaction.type);
  const sub = transaction.item_count
    ? `${transaction.item_count} items${transaction.item_category_names?.length ? ` · ${transaction.item_category_names.slice(0, 2).join(", ")}${transaction.item_category_names.length > 2 ? ` + ${transaction.item_category_names.length - 2} more` : ""}` : ""}`
    : transaction.category_name ?? typeLabel(transaction.type);
  const amount = privacyMode
    ? "₹ ••••"
    : formatMoney(transaction.amount_minor, transaction.currency);
  const isEditable = transaction.type === "income" || transaction.type === "expense";

  function handleLongPress() {
    if (!isEditable) {
      Alert.alert("Not editable", "Transfers and goal transactions cannot be edited here.");
      return;
    }
    Alert.alert(
      label,
      "What would you like to do?",
      [
        { text: "Edit", onPress: () => onEdit(transaction) },
        { text: "Delete", style: "destructive", onPress: () => onDelete(transaction) },
        { text: "Cancel", style: "cancel" },
      ],
    );
  }

  return (
    <Pressable
      style={styles.row}
      android_ripple={{ color: "rgba(0,0,0,0.08)", borderless: false }}
      onPress={() => onPress(transaction)}
      onLongPress={handleLongPress}
      delayLongPress={400}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${amount}. Long press to edit or delete.`}
    >
      <View style={styles.rowLeft}>
        <Text style={styles.rowLabel} numberOfLines={1}>{label}</Text>
        <Text style={styles.rowSub}>{sub}</Text>
      </View>
      <Text style={[styles.rowAmount, credit ? styles.credit : styles.debit]}>
        {credit ? "+" : "−"}{amount}
      </Text>
    </Pressable>
  );
}

// ── AddTransactionModal ───────────────────────────────────────────────────────

interface AddTransactionModalProps {
  visible: boolean;
  onClose: () => void;
  onSaved: () => void;
  accounts: AccountJSON[];
  categories: CategoryJSON[];
  accessToken: string;
  onManageCategories: () => void;
}

function AddTransactionModal({
  visible,
  onClose,
  onSaved,
  accounts,
  categories,
  accessToken,
  onManageCategories,
}: AddTransactionModalProps) {
  const theme = useTheme();
  const itemStyles = useMemo(() => makeItemizedStyles(theme), [theme]);
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [itemized, setItemized] = useState(false);
  const [items, setItems] = useState<Array<{
    key: string;
    name: string;
    brand: string;
    amountText: string;
    amountMinor: number;
    categoryId: string;
  }>>([]);
  const [categoryTarget, setCategoryTarget] = useState<string | null>(null);
  const [amountText, setAmountText] = useState("");
  const [merchant, setMerchant] = useState("");
  const [occurredAt, setOccurredAt] = useState(todayISO());
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    accounts.length > 0 ? accounts[0].id : null,
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    categories.length > 0 ? categories[0].id : null,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Eligible accounts: bank/cash for expense, any non-credit for income
  const eligibleAccounts = accounts.filter((a) => !a.is_archived);

  async function handleSave() {
    setError(null);
    const amountMinor = itemized
      ? items.reduce((sum, item) => sum + item.amountMinor, 0)
      : majorToMinor(amountText);
    if (amountMinor <= 0) {
      setError(itemized ? "Add item amounts greater than zero." : "Enter a valid amount greater than zero.");
      return;
    }
    if (itemized && (items.length === 0 || items.some((item) => !item.name.trim() || !item.categoryId || item.amountMinor <= 0))) {
      setError("Each item needs a name, positive amount, and category.");
      return;
    }
    if (!selectedAccountId) {
      setError("Select an account.");
      return;
    }
    if (!itemized && !selectedCategoryId) {
      setError("Select a category.");
      return;
    }
    if (itemized && kind !== "expense") {
      setError("Only expenses can contain purchase items.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredAt)) {
      setError("Date must be YYYY-MM-DD.");
      return;
    }

    setSaving(true);
    try {
      await api.createTransaction(
        {
          kind,
          account_id: selectedAccountId,
          category_id: itemized ? items[0]!.categoryId : selectedCategoryId!,
          amount_minor: amountMinor,
          merchant: merchant.trim() || undefined,
          occurred_at: occurredAt,
          ...(itemized ? {
            items: items.map((item) => ({
              name: item.name.trim(),
              brand: item.brand.trim() || undefined,
              amount_minor: item.amountMinor,
              category_id: item.categoryId,
            })),
          } : {}),
        },
        accessToken,
      );
      // Reset form
      setAmountText("");
      setMerchant("");
      setOccurredAt(todayISO());
      setKind("expense");
      setItemized(false);
      setItems([]);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save transaction.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.modalWrapper} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={onClose} style={styles.modalCancelBtn}>
            <Text style={styles.modalCancelText}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.modalTitle}>Add Transaction</Text>
          <TouchableOpacity onPress={handleSave} style={styles.modalSaveBtn} disabled={saving}>
            <Text style={[styles.modalSaveText, saving && styles.dimmed]}>
              {saving ? "Saving…" : "Save"}
            </Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
          {/* Type tabs */}
          <View style={styles.typeTabs}>
            <TouchableOpacity
              style={[styles.typeTab, kind === "expense" && styles.typeTabActive]}
              onPress={() => setKind("expense")}
            >
              <Text style={[styles.typeTabText, kind === "expense" && styles.typeTabActiveText]}>
                Expense
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.typeTab, kind === "income" && styles.typeTabActive]}
              onPress={() => { setKind("income"); setItemized(false); }}
            >
              <Text style={[styles.typeTabText, kind === "income" && styles.typeTabActiveText]}>
                Income
              </Text>
            </TouchableOpacity>
          </View>

          {kind === "expense" ? (
            <Pressable
              style={[itemStyles.toggle, itemized && itemStyles.toggleActive]}
              onPress={() => setItemized((value) => !value)}
              accessibilityRole="button"
              accessibilityState={{ selected: itemized }}
              accessibilityLabel={itemized ? "Use single-category expense" : "Add multiple items"}
            >
              <Text style={itemStyles.toggleText}>{itemized ? "Use one category" : "Add multiple items"}</Text>
            </Pressable>
          ) : null}

          {!itemized ? (
            <View style={styles.formGroup}>
              <Text style={styles.formLabel}>Amount ({accounts.find((a) => a.id === selectedAccountId)?.currency ?? "INR"})</Text>
              <TextInput
                style={styles.formInput}
                placeholder="0.00"
                keyboardType="decimal-pad"
                value={amountText}
                onChangeText={setAmountText}
                accessibilityLabel="Amount"
              />
            </View>
          ) : (
            <View style={itemStyles.section}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View>
                  <Text style={itemStyles.itemTitle}>Items</Text>
                  <Text style={itemStyles.muted}>One purchase · one account movement</Text>
                </View>
                <Pressable
                  style={itemStyles.primaryButton}
                  onPress={() => setItems((current) => [...current, {
                    key: `item-${Date.now()}-${current.length}`,
                    name: "",
                    brand: "",
                    amountText: "",
                    amountMinor: 0,
                    categoryId: "",
                  }])}
                  accessibilityRole="button"
                  accessibilityLabel="Add item"
                >
                  <Text style={itemStyles.primaryButtonText}>+ Add item</Text>
                </Pressable>
              </View>
              {items.map((item, index) => (
                <View key={item.key} style={itemStyles.itemCard}>
                  <Text style={itemStyles.itemTitle}>Item {index + 1}</Text>
                  <Text style={itemStyles.fieldLabel}>Name *</Text>
                  <TextInput
                    style={itemStyles.itemInput}
                    value={item.name}
                    onChangeText={(name) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, name } : row))}
                    placeholder="e.g. Milk"
                    placeholderTextColor={theme.foregroundSubtle}
                    accessibilityLabel={`Item ${index + 1} name`}
                  />
                  <Text style={itemStyles.fieldLabel}>Brand (optional)</Text>
                  <TextInput
                    style={itemStyles.itemInput}
                    value={item.brand}
                    onChangeText={(brand) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, brand } : row))}
                    placeholder="e.g. Amul"
                    placeholderTextColor={theme.foregroundSubtle}
                    accessibilityLabel={`Item ${index + 1} brand`}
                  />
                  <Text style={itemStyles.fieldLabel}>Amount ({accounts.find((a) => a.id === selectedAccountId)?.currency ?? "INR"}) *</Text>
                  <TextInput
                    style={itemStyles.itemInput}
                    value={item.amountText}
                    onChangeText={(amountText) => {
                      const amountMinor = majorToMinor(amountText);
                      setItems((current) => current.map((row) => row.key === item.key ? { ...row, amountText, amountMinor } : row));
                    }}
                    placeholder="0.00"
                    keyboardType="decimal-pad"
                    accessibilityLabel={`Item ${index + 1} amount`}
                  />
                  <Pressable
                    style={itemStyles.itemInput}
                    onPress={() => setCategoryTarget(categoryTarget === item.key ? null : item.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Choose category for item ${index + 1}`}
                  >
                    <Text style={{ color: item.categoryId ? theme.foreground : theme.foregroundMuted }}>
                      {categories.find((category) => category.id === item.categoryId)?.name ?? "Choose category *"}
                    </Text>
                  </Pressable>
                  {categoryTarget === item.key ? (
                    <View>
                      {categories.map((category) => (
                        <Pressable
                          key={category.id}
                          style={itemStyles.categoryOption}
                          onPress={() => {
                            setItems((current) => current.map((row) => row.key === item.key ? { ...row, categoryId: category.id } : row));
                            setCategoryTarget(null);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`Set category ${category.name}`}
                        >
                          <Text style={{ color: theme.foreground }}>{category.name}</Text>
                        </Pressable>
                      ))}
                      <Pressable style={itemStyles.categoryOption} onPress={onManageCategories} accessibilityRole="button" accessibilityLabel="Manage categories">
                        <Text style={{ color: theme.primary, fontWeight: typography.weight.semibold }}>Manage categories</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  <Pressable
                    style={[itemStyles.categoryOption, { borderBottomWidth: 0 }]}
                    onPress={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove item ${item.name || index + 1}`}
                  >
                    <Text style={{ color: theme.destructive }}>Remove item</Text>
                  </Pressable>
                </View>
              ))}
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={itemStyles.itemTitle}>Purchase total</Text>
                <Text style={{ color: theme.expense, fontSize: typography.size.xl, fontWeight: typography.weight.semibold }}>
                  {formatMoney(items.reduce((sum, item) => sum + item.amountMinor, 0), accounts.find((a) => a.id === selectedAccountId)?.currency ?? "INR")}
                </Text>
              </View>
            </View>
          )}

          {/* Merchant */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Merchant / description (optional)</Text>
            <TextInput
              style={styles.formInput}
              placeholder="e.g. Swiggy"
              value={merchant}
              onChangeText={setMerchant}
              maxLength={120}
            />
          </View>

          {/* Date */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Date (YYYY-MM-DD)</Text>
            <TextInput
              style={styles.formInput}
              placeholder="2026-10-20"
              value={occurredAt}
              onChangeText={setOccurredAt}
              maxLength={10}
            />
          </View>

          {/* Account picker */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Account</Text>
            {eligibleAccounts.length === 0 ? (
              <Text style={styles.emptyPicker}>No accounts found. Add one in Settings.</Text>
            ) : (
              eligibleAccounts.map((a) => (
                <TouchableOpacity
                  key={a.id}
                  style={[styles.pickerRow, selectedAccountId === a.id && styles.pickerRowSelected]}
                  onPress={() => {
                    const selectedAccount = accounts.find((account) => account.id === selectedAccountId);
                    if (itemized && items.length > 0 && selectedAccount && selectedAccount.currency !== a.currency) {
                      setError("Choose the account currency before adding items.");
                      return;
                    }
                    setSelectedAccountId(a.id);
                  }}
                >
                  <Text style={[styles.pickerRowText, selectedAccountId === a.id && styles.pickerRowTextSelected]}>
                    {a.name}
                  </Text>
                  {selectedAccountId === a.id && <Text style={styles.checkmark}>✓</Text>}
                </TouchableOpacity>
              ))
            )}
          </View>

          {/* Category picker stays simple for a single transaction. */}
          {!itemized ? <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Category</Text>
            {categories.length === 0 ? (
              <Text style={styles.emptyPicker}>No categories found.</Text>
            ) : (
              categories.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={[styles.pickerRow, selectedCategoryId === c.id && styles.pickerRowSelected]}
                  onPress={() => setSelectedCategoryId(c.id)}
                >
                  <Text style={[styles.pickerRowText, selectedCategoryId === c.id && styles.pickerRowTextSelected]}>
                    {c.name}
                  </Text>
                  {selectedCategoryId === c.id && <Text style={styles.checkmark}>✓</Text>}
                </TouchableOpacity>
              ))
            )}
          </View> : null}

          {error && <Text style={styles.formError}>{error}</Text>}

          <View style={styles.bottomPad} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── EditTransactionModal ──────────────────────────────────────────────────────

interface EditTransactionModalProps {
  visible: boolean;
  transaction: TransactionJSON;
  onClose: () => void;
  onSaved: () => void;
  accounts: AccountJSON[];
  categories: CategoryJSON[];
  accessToken: string;
}

function EditTransactionModal({
  visible,
  transaction,
  onClose,
  onSaved,
  accounts,
  categories,
  accessToken,
}: EditTransactionModalProps) {
  const theme = useTheme();
  const itemStyles = useMemo(() => makeItemizedStyles(theme), [theme]);
  const [itemized, setItemized] = useState(Boolean(transaction.is_itemized));
  const [items, setItems] = useState<Array<{
    id?: string;
    key: string;
    name: string;
    brand: string;
    amountText: string;
    amountMinor: number;
    categoryId: string;
    refundedMinor: number;
  }>>([]);
  const [itemsLoading, setItemsLoading] = useState(Boolean(transaction.is_itemized));
  const [categoryTarget, setCategoryTarget] = useState<string | null>(null);
  const [amountText, setAmountText] = useState(
    minorToMajor(transaction.amount_minor).toFixed(2),
  );
  const [merchant, setMerchant] = useState(transaction.merchant ?? "");
  const [occurredAt, setOccurredAt] = useState(
    groupKey(transaction.occurred_at),
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(transaction.account_id);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(transaction.category_id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleAccounts = accounts.filter((a) => !a.is_archived);

  useEffect(() => {
    if (!visible || !transaction.is_itemized) return;
    setItemsLoading(true);
    api.getTransactionDetails(accessToken, transaction.id)
      .then(({ transaction: detail }) => setItems(detail.items.map((item) => ({
        id: item.id,
        key: item.id,
        name: item.item_name,
        brand: item.brand ?? "",
        amountText: minorToMajor(item.amount_minor).toFixed(2),
        amountMinor: item.amount_minor,
        categoryId: item.category_id,
        refundedMinor: item.refunded_minor,
      }))))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't load transaction items."))
      .finally(() => setItemsLoading(false));
  }, [visible, transaction.id, transaction.is_itemized, accessToken]);

  async function handleSave() {
    setError(null);
    const amountMinor = itemized ? items.reduce((sum, item) => sum + item.amountMinor, 0) : majorToMinor(amountText);
    if (amountMinor <= 0) {
      setError("Enter a valid amount greater than zero.");
      return;
    }
    if (!selectedAccountId) {
      setError("Select an account.");
      return;
    }
    if (!itemized && !selectedCategoryId) {
      setError("Select a category.");
      return;
    }
    if (itemized && (items.length === 0 || items.some((item) => !item.name.trim() || item.amountMinor <= 0 || !item.categoryId))) {
      setError("Each item needs a name, positive amount, and category.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredAt)) {
      setError("Date must be YYYY-MM-DD.");
      return;
    }

    setSaving(true);
    try {
      await api.updateTransaction(
        {
          transaction_id: transaction.id,
          account_id: selectedAccountId,
          category_id: itemized ? items[0]!.categoryId : selectedCategoryId!,
          amount_minor: amountMinor,
          merchant: merchant.trim() || undefined,
          occurred_at: occurredAt,
          ...(itemized ? {
            items: items.map((item) => ({
              ...(item.id ? { id: item.id } : {}),
              name: item.name.trim(),
              brand: item.brand.trim() || undefined,
              amount_minor: item.amountMinor,
              category_id: item.categoryId,
            })),
          } : {}),
        },
        accessToken,
      );
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.modalWrapper} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={onClose} style={styles.modalCancelBtn}>
            <Text style={styles.modalCancelText}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.modalTitle}>Edit Transaction</Text>
          <TouchableOpacity onPress={handleSave} style={styles.modalSaveBtn} disabled={saving}>
            <Text style={[styles.modalSaveText, saving && styles.dimmed]}>
              {saving ? "Saving…" : "Save"}
            </Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
          {!itemized ? (
            <View style={styles.formGroup}>
              <Text style={styles.formLabel}>Amount (₹)</Text>
              <TextInput
                style={styles.formInput}
                placeholder="0.00"
                keyboardType="decimal-pad"
                value={amountText}
                onChangeText={setAmountText}
                accessibilityLabel="Amount"
              />
            </View>
          ) : null}

          {/* Merchant */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Merchant / description (optional)</Text>
            <TextInput
              style={styles.formInput}
              placeholder="e.g. Swiggy"
              value={merchant}
              onChangeText={setMerchant}
              maxLength={120}
            />
          </View>

          {itemized ? (
            <View style={itemStyles.section}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View>
                  <Text style={itemStyles.itemTitle}>Purchase items</Text>
                  <Text style={itemStyles.muted}>Edit products and categories. Total is recalculated.</Text>
                </View>
                <Pressable
                  style={itemStyles.primaryButton}
                  onPress={() => setItems((current) => [...current, {
                    key: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    name: "",
                    brand: "",
                    amountText: "",
                    amountMinor: 0,
                    categoryId: "",
                    refundedMinor: 0,
                  }])}
                  accessibilityRole="button"
                  accessibilityLabel="Add item"
                >
                  <Text style={itemStyles.primaryButtonText}>+ Add item</Text>
                </Pressable>
              </View>
              {itemsLoading ? <ActivityIndicator color={theme.primary} accessibilityLabel="Loading items" /> : null}
              {items.map((item, index) => {
                const hasRefund = item.refundedMinor > 0;
                return (
                  <View key={item.key} style={itemStyles.itemCard}>
                    <Text style={itemStyles.itemTitle}>Item {index + 1}</Text>
                    <Text style={itemStyles.fieldLabel}>Name *</Text>
                    <TextInput
                      style={itemStyles.itemInput}
                      value={item.name}
                      onChangeText={(name) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, name } : row))}
                      accessibilityLabel={`Item ${index + 1} name`}
                    />
                    <Text style={itemStyles.fieldLabel}>Brand (optional)</Text>
                    <TextInput
                      style={itemStyles.itemInput}
                      value={item.brand}
                      onChangeText={(brand) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, brand } : row))}
                      accessibilityLabel={`Item ${index + 1} brand`}
                    />
                    <Text style={itemStyles.fieldLabel}>Amount *</Text>
                    <TextInput
                      style={itemStyles.itemInput}
                      value={item.amountText}
                      editable={!hasRefund}
                      keyboardType="decimal-pad"
                      onChangeText={(amountText) => setItems((current) => current.map((row) => row.key === item.key
                        ? { ...row, amountText, amountMinor: majorToMinor(amountText) }
                        : row))}
                      accessibilityLabel={`Item ${index + 1} amount`}
                    />
                    <Pressable
                      style={itemStyles.itemInput}
                      onPress={() => setCategoryTarget(categoryTarget === item.key ? null : item.key)}
                      disabled={hasRefund}
                      accessibilityRole="button"
                      accessibilityLabel={`Choose category for item ${index + 1}`}
                    >
                      <Text style={{ color: theme.foreground }}>
                        {categories.find((category) => category.id === item.categoryId)?.name ?? "Choose category *"}
                      </Text>
                    </Pressable>
                    {categoryTarget === item.key ? categories.map((category) => (
                      <Pressable
                        key={category.id}
                        style={itemStyles.categoryOption}
                        onPress={() => {
                          setItems((current) => current.map((row) => row.key === item.key ? { ...row, categoryId: category.id } : row));
                          setCategoryTarget(null);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Set category ${category.name}`}
                      >
                        <Text style={{ color: theme.foreground }}>{category.name}</Text>
                      </Pressable>
                    )) : null}
                    <Pressable
                      style={itemStyles.categoryOption}
                      disabled={hasRefund}
                      onPress={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove item ${item.name || index + 1}`}
                    >
                      <Text style={{ color: hasRefund ? theme.foregroundMuted : theme.destructive }}>
                        {hasRefund ? "Refund exists — item cannot be removed" : "Remove item"}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={itemStyles.itemTitle}>Purchase total</Text>
                <Text style={{ color: theme.expense, fontSize: typography.size.xl, fontWeight: typography.weight.semibold }}>
                  {formatMoney(items.reduce((sum, item) => sum + item.amountMinor, 0), transaction.currency)}
                </Text>
              </View>
            </View>
          ) : null}

          {/* Date */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Date (YYYY-MM-DD)</Text>
            <TextInput
              style={styles.formInput}
              placeholder="2026-10-20"
              value={occurredAt}
              onChangeText={setOccurredAt}
              maxLength={10}
            />
          </View>

          {/* Account picker */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Account</Text>
            {eligibleAccounts.length === 0 ? (
              <Text style={styles.emptyPicker}>No accounts found.</Text>
            ) : (
              eligibleAccounts.filter((a) => !itemized || a.currency === transaction.currency).map((a) => (
                <TouchableOpacity
                  key={a.id}
                  style={[styles.pickerRow, selectedAccountId === a.id && styles.pickerRowSelected]}
                  onPress={() => {
                    const current = accounts.find((account) => account.id === selectedAccountId);
                    if (itemized && items.length > 0 && current && current.currency !== a.currency) {
                      setError("The account currency must match the purchase currency.");
                      return;
                    }
                    setSelectedAccountId(a.id);
                  }}
                >
                  <Text style={[styles.pickerRowText, selectedAccountId === a.id && styles.pickerRowTextSelected]}>
                    {a.name}
                  </Text>
                  {selectedAccountId === a.id && <Text style={styles.checkmark}>✓</Text>}
                </TouchableOpacity>
              ))
            )}
          </View>

          {/* Category picker */}
          {!itemized ? <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Category</Text>
            {categories.length === 0 ? (
              <Text style={styles.emptyPicker}>No categories found.</Text>
            ) : (
              categories.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={[styles.pickerRow, selectedCategoryId === c.id && styles.pickerRowSelected]}
                  onPress={() => setSelectedCategoryId(c.id)}
                >
                  <Text style={[styles.pickerRowText, selectedCategoryId === c.id && styles.pickerRowTextSelected]}>
                    {c.name}
                  </Text>
                  {selectedCategoryId === c.id && <Text style={styles.checkmark}>✓</Text>}
                </TouchableOpacity>
              ))
            )}
          </View> : null}

          {error && <Text style={styles.formError}>{error}</Text>}

          <View style={styles.bottomPad} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function makeTransactionDetailStyles(t: Theme) {
  return StyleSheet.create({
    wrapper: { flex: 1, backgroundColor: t.background },
    header: {
      minHeight: 56,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.separator,
      backgroundColor: t.card,
    },
    headerButton: { minWidth: 48, minHeight: 48, justifyContent: "center" },
    headerButtonText: { color: t.primary, fontSize: typography.size.base, fontWeight: typography.weight.semibold },
    title: { color: t.foreground, fontSize: typography.size.lg, fontWeight: typography.weight.semibold, flexShrink: 1 },
    content: { padding: spacing.lg, paddingBottom: spacing.xxl },
    sectionTitle: {
      color: t.foregroundMuted,
      fontSize: typography.size.sm,
      fontWeight: typography.weight.semibold,
      textTransform: "uppercase",
      letterSpacing: 0.5,
      marginBottom: spacing.sm,
      marginTop: spacing.md,
    },
    row: {
      minHeight: 56,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.separator,
    },
    itemName: { color: t.foreground, fontSize: typography.size.md, fontWeight: typography.weight.medium },
    fieldLabel: { color: t.foreground, fontSize: typography.size.sm, fontWeight: typography.weight.medium },
    muted: { color: t.foregroundMuted, fontSize: typography.size.xs, marginTop: spacing.xs },
    amount: { color: t.expense, fontSize: typography.size.lg, fontWeight: typography.weight.semibold },
    positiveAmount: { color: t.income, fontSize: typography.size.sm, fontWeight: typography.weight.medium, marginTop: spacing.sm },
    card: {
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.lg,
      padding: spacing.md,
      marginBottom: spacing.md,
    },
    input: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      color: t.foreground,
      backgroundColor: t.card,
      fontSize: typography.size.base,
      marginTop: spacing.xs,
    },
    button: {
      minHeight: 48,
      borderRadius: radius.md,
      backgroundColor: t.primary,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: spacing.md,
      marginTop: spacing.sm,
    },
    buttonText: { color: t.primaryForeground, fontSize: typography.size.base, fontWeight: typography.weight.semibold },
    outlineButton: {
      minHeight: 48,
      borderWidth: 1,
      borderColor: t.border,
      borderRadius: radius.md,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: spacing.md,
      marginTop: spacing.sm,
    },
    outlineText: { color: t.foreground, fontSize: typography.size.sm, fontWeight: typography.weight.medium },
    error: { color: t.destructive, fontSize: typography.size.sm, marginTop: spacing.sm },
  });
}

interface TransactionDetailsModalProps {
  visible: boolean;
  transaction: TransactionJSON;
  accounts: AccountJSON[];
  privacyMode: boolean;
  accessToken: string;
  onClose: () => void;
  onEdit: () => void;
  onMutated: () => void;
}

function TransactionDetailsModal({
  visible,
  transaction,
  accounts,
  privacyMode,
  accessToken,
  onClose,
  onEdit,
  onMutated,
}: TransactionDetailsModalProps) {
  const theme = useTheme();
  const detailStyles = useMemo(() => makeTransactionDetailStyles(theme), [theme]);
  const [detail, setDetail] = useState<TransactionDetailsJSON | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refundItemId, setRefundItemId] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundAccountId, setRefundAccountId] = useState(transaction.account_id);
  const [savingRefund, setSavingRefund] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.getTransactionDetails(accessToken, transaction.id);
      setDetail(response.transaction);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load transaction details.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, transaction.id]);

  useEffect(() => {
    if (visible) void loadDetail();
  }, [visible, loadDetail]);

  const categoryTotals = new Map<string, number>();
  for (const item of detail?.items ?? []) {
    categoryTotals.set(
      item.category_id,
      (categoryTotals.get(item.category_id) ?? 0) + item.amount_minor - item.refunded_minor,
    );
  }

  async function saveRefund(item: TransactionItemJSON) {
    const amountMinor = majorToMinor(refundAmount);
    const remaining = item.amount_minor - item.refunded_minor;
    if (amountMinor <= 0 || amountMinor > remaining) {
      setError(`Refund must be positive and no more than ${formatMoney(remaining, transaction.currency)}.`);
      return;
    }
    if (!refundAccountId) {
      setError("Choose the account where the refund was received.");
      return;
    }
    setSavingRefund(true);
    setError(null);
    try {
      await api.recordItemRefund({
        transaction_id: transaction.id,
        item_id: item.id,
        account_id: refundAccountId,
        amount_minor: amountMinor,
        occurred_at: new Date().toISOString(),
      }, accessToken);
      setRefundItemId(null);
      setRefundAmount("");
      await loadDetail();
      onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record this refund.");
    } finally {
      setSavingRefund(false);
    }
  }

  const refundAccounts = accounts.filter((account) =>
    !account.is_archived &&
    account.currency === transaction.currency &&
    ["bank", "cash", "credit_card"].includes(account.type),
  );
  const editable = (transaction.type === "expense" || transaction.type === "income") &&
    !transaction.refund_of_item_id && !transaction.refund_event_id && !transaction.refund_status;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={detailStyles.wrapper}>
        <View style={detailStyles.header}>
          <Pressable style={detailStyles.headerButton} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close transaction details">
            <Text style={detailStyles.headerButtonText}>Close</Text>
          </Pressable>
          <Text style={detailStyles.title} numberOfLines={1}>
            {transaction.merchant ?? transaction.item_name ?? typeLabel(transaction.type)}
          </Text>
          {editable ? (
            <Pressable style={detailStyles.headerButton} onPress={onEdit} accessibilityRole="button" accessibilityLabel="Edit transaction">
              <Text style={detailStyles.headerButtonText}>Edit</Text>
            </Pressable>
          ) : <View style={detailStyles.headerButton} />}
        </View>
        {loading && !detail ? (
          <View style={styles.center}><ActivityIndicator size="large" color={theme.primary} accessibilityLabel="Loading transaction details" /></View>
        ) : error && !detail ? (
          <View style={styles.center}>
            <Text style={detailStyles.error}>{error}</Text>
            <Pressable onPress={() => void loadDetail()} accessibilityRole="button" accessibilityLabel="Retry loading details">
              <Text style={detailStyles.headerButtonText}>Try again</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={detail?.items ?? []}
            keyExtractor={(item) => item.id}
            contentContainerStyle={detailStyles.content}
            ListHeaderComponent={
              <View>
                <View style={detailStyles.card}>
                  <Text style={detailStyles.sectionTitle}>Purchase</Text>
                  <Text style={detailStyles.amount}>
                    {privacyMode ? "••••" : formatMoney(transaction.amount_minor, transaction.currency)}
                  </Text>
                  <Text style={detailStyles.muted}>{toLocalDate(transaction.occurred_at)}</Text>
                  {detail?.is_itemized ? (
                    <Text style={detailStyles.muted}>{detail.items.length} items · one account movement</Text>
                  ) : null}
                </View>
                {detail?.is_itemized ? (
                  <View style={detailStyles.card}>
                    <Text style={detailStyles.sectionTitle}>Net category spending</Text>
                    {[...categoryTotals].map(([categoryId, amountMinor]) => {
                      const item = detail.items.find((row) => row.category_id === categoryId);
                      return (
                        <View key={categoryId} style={detailStyles.row}>
                          <Text style={detailStyles.itemName}>{item?.category_name ?? "Category"}</Text>
                          <Text style={detailStyles.amount}>
                            {privacyMode ? "••••" : formatMoney(amountMinor, transaction.currency)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {error ? <Text style={detailStyles.error} accessibilityLiveRegion="polite">{error}</Text> : null}
                {detail?.is_itemized ? <Text style={detailStyles.sectionTitle}>Items</Text> : null}
              </View>
            }
            renderItem={({ item, index }) => {
              const remaining = item.amount_minor - item.refunded_minor;
              return (
                <View style={detailStyles.card}>
                  <View style={detailStyles.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={detailStyles.itemName}>{item.item_name}</Text>
                      <Text style={detailStyles.muted}>{[item.brand, item.category_name].filter(Boolean).join(" · ")}</Text>
                    </View>
                    <Text style={detailStyles.amount}>
                      {privacyMode ? "••••" : formatMoney(item.amount_minor, transaction.currency)}
                    </Text>
                  </View>
                  {item.refunds.map((refund) => (
                    <Text key={refund.id} style={detailStyles.positiveAmount}>
                      Refund · {privacyMode ? "••••" : formatMoney(refund.amount_minor, transaction.currency)} · {toLocalDate(refund.occurred_at)}
                    </Text>
                  ))}
                  {remaining > 0 ? (
                    refundItemId === item.id ? (
                      <View style={{ marginTop: spacing.md }}>
                        <Text style={detailStyles.fieldLabel}>Refund amount (up to {privacyMode ? "••••" : formatMoney(remaining, transaction.currency)})</Text>
                        <TextInput
                          style={detailStyles.input}
                          value={refundAmount}
                          onChangeText={setRefundAmount}
                          keyboardType="decimal-pad"
                          placeholder="0.00"
                          accessibilityLabel={`Refund amount for ${item.item_name}`}
                        />
                        <Text style={[detailStyles.fieldLabel, { marginTop: spacing.sm }]}>Refund received into</Text>
                        {refundAccounts.map((account) => (
                          <Pressable
                            key={account.id}
                            style={detailStyles.outlineButton}
                            onPress={() => setRefundAccountId(account.id)}
                            accessibilityRole="button"
                            accessibilityLabel={`Refund account ${account.name}`}
                            accessibilityState={{ selected: refundAccountId === account.id }}
                          >
                            <Text style={detailStyles.outlineText}>{refundAccountId === account.id ? "✓ " : ""}{account.name}</Text>
                          </Pressable>
                        ))}
                        <Pressable style={detailStyles.button} onPress={() => void saveRefund(item)} disabled={savingRefund} accessibilityRole="button" accessibilityLabel="Save refund">
                          <Text style={detailStyles.buttonText}>{savingRefund ? "Saving…" : "Record refund"}</Text>
                        </Pressable>
                        <Pressable style={detailStyles.outlineButton} onPress={() => setRefundItemId(null)} accessibilityRole="button" accessibilityLabel="Cancel refund">
                          <Text style={detailStyles.outlineText}>Cancel</Text>
                        </Pressable>
                      </View>
                    ) : (
                      <Pressable
                        style={detailStyles.outlineButton}
                        onPress={() => {
                          setRefundItemId(item.id);
                          setRefundAccountId(transaction.account_id);
                          setRefundAmount("");
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Record refund for ${item.item_name}`}
                      >
                        <Text style={detailStyles.outlineText}>Record return / refund</Text>
                      </Pressable>
                    )
                  ) : (
                    <Text style={detailStyles.muted}>Fully refunded · original purchase retained</Text>
                  )}
                  <Text style={detailStyles.muted}>Item {index + 1} of {detail?.items.length ?? 0}</Text>
                </View>
              );
            }}
            ListFooterComponent={detail?.is_itemized ? (
              <View style={[detailStyles.card, detailStyles.row]}>
                <Text style={detailStyles.itemName}>Purchase total</Text>
                <Text style={detailStyles.amount}>
                  {privacyMode ? "••••" : formatMoney(transaction.amount_minor, transaction.currency)}
                </Text>
              </View>
            ) : null}
          />
        )}
      </View>
    </Modal>
  );
}

// ── FilterSheet ───────────────────────────────────────────────────────────────

interface FilterSheetProps {
  visible: boolean;
  onClose: () => void;
  onApply: (filters: ActiveFilters) => void;
  onClear: () => void;
  accounts: AccountJSON[];
  categories: CategoryJSON[];
  initialFilters: ActiveFilters;
}

const DATE_MODES: { value: DateFilterMode; label: string }[] = [
  { value: "all", label: "All dates" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "custom", label: "Custom range" },
];

function FilterSheet({ visible, onClose, onApply, onClear, accounts, categories, initialFilters }: FilterSheetProps) {
  const [draftAccountId, setDraftAccountId] = useState<string | null>(initialFilters.accountId);
  const [draftCategoryId, setDraftCategoryId] = useState<string | null>(initialFilters.categoryId);
  const [draftDateMode, setDraftDateMode] = useState<DateFilterMode>(initialFilters.dateMode);
  const [draftFrom, setDraftFrom] = useState(initialFilters.from);
  const [draftTo, setDraftTo] = useState(initialFilters.to);
  const [validationError, setValidationError] = useState<string | null>(null);

  const { accountId: initAccountId, categoryId: initCategoryId, dateMode: initDateMode, from: initFrom, to: initTo } = initialFilters;
  useEffect(() => {
    if (visible) {
      setDraftAccountId(initAccountId);
      setDraftCategoryId(initCategoryId);
      setDraftDateMode(initDateMode);
      setDraftFrom(initFrom);
      setDraftTo(initTo);
      setValidationError(null);
    }
  }, [visible, initAccountId, initCategoryId, initDateMode, initFrom, initTo]);

  function handleApply() {
    if (draftDateMode === "custom") {
      if (draftFrom && !isValidCalendarDate(draftFrom)) {
        setValidationError("Start date is not a valid calendar date (YYYY-MM-DD).");
        return;
      }
      if (draftTo && !isValidCalendarDate(draftTo)) {
        setValidationError("End date is not a valid calendar date (YYYY-MM-DD).");
        return;
      }
      if (draftFrom && draftTo && draftFrom > draftTo) {
        setValidationError("End date must be on or after the start date.");
        return;
      }
    }
    setValidationError(null);
    onApply({ accountId: draftAccountId, categoryId: draftCategoryId, dateMode: draftDateMode, from: draftFrom, to: draftTo });
  }

  function handleClearAndClose() {
    onClear();
  }

  const eligibleAccounts = accounts.filter((a) => !a.is_archived);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.modalWrapper}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={onClose} style={styles.modalCancelBtn}>
            <Text style={styles.modalCancelText}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.modalTitle}>Filters</Text>
          <TouchableOpacity onPress={handleClearAndClose} style={styles.modalCancelBtn}>
            <Text style={[styles.modalCancelText, styles.filterClearAllText]}>Clear all</Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
          {/* Account filter */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Account</Text>
            <TouchableOpacity
              style={[styles.pickerRow, draftAccountId === null && styles.pickerRowSelected]}
              onPress={() => setDraftAccountId(null)}
              accessibilityLabel="All accounts"
            >
              <Text style={[styles.pickerRowText, draftAccountId === null && styles.pickerRowTextSelected]}>
                All accounts
              </Text>
              {draftAccountId === null && <Text style={styles.checkmark}>✓</Text>}
            </TouchableOpacity>
            {eligibleAccounts.map((a) => (
              <TouchableOpacity
                key={a.id}
                style={[styles.pickerRow, draftAccountId === a.id && styles.pickerRowSelected]}
                onPress={() => setDraftAccountId(a.id)}
                accessibilityLabel={a.name}
              >
                <Text style={[styles.pickerRowText, draftAccountId === a.id && styles.pickerRowTextSelected]}>
                  {a.name}
                </Text>
                {draftAccountId === a.id && <Text style={styles.checkmark}>✓</Text>}
              </TouchableOpacity>
            ))}
          </View>

          {/* Category filter */}
          {categories.length > 0 && (
            <View style={styles.formGroup}>
              <Text style={styles.formLabel}>Category</Text>
              <TouchableOpacity
                style={[styles.pickerRow, draftCategoryId === null && styles.pickerRowSelected]}
                onPress={() => setDraftCategoryId(null)}
                accessibilityLabel="All categories"
              >
                <Text style={[styles.pickerRowText, draftCategoryId === null && styles.pickerRowTextSelected]}>
                  All categories
                </Text>
                {draftCategoryId === null && <Text style={styles.checkmark}>✓</Text>}
              </TouchableOpacity>
              {categories.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={[styles.pickerRow, draftCategoryId === c.id && styles.pickerRowSelected]}
                  onPress={() => setDraftCategoryId(c.id)}
                  accessibilityLabel={c.name}
                >
                  <Text style={[styles.pickerRowText, draftCategoryId === c.id && styles.pickerRowTextSelected]}>
                    {c.icon ? `${c.icon} ${c.name}` : c.name}
                  </Text>
                  {draftCategoryId === c.id && <Text style={styles.checkmark}>✓</Text>}
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Date filter */}
          <View style={styles.formGroup}>
            <Text style={styles.formLabel}>Date range</Text>
            {DATE_MODES.map(({ value, label }) => (
              <TouchableOpacity
                key={value}
                style={[styles.pickerRow, draftDateMode === value && styles.pickerRowSelected]}
                onPress={() => { setDraftDateMode(value); setValidationError(null); }}
                accessibilityLabel={label}
              >
                <Text style={[styles.pickerRowText, draftDateMode === value && styles.pickerRowTextSelected]}>
                  {label}
                </Text>
                {draftDateMode === value && <Text style={styles.checkmark}>✓</Text>}
              </TouchableOpacity>
            ))}
          </View>

          {draftDateMode === "custom" && (
            <View style={styles.formGroup}>
              <Text style={styles.formLabel}>From (YYYY-MM-DD)</Text>
              <TextInput
                style={styles.formInput}
                placeholder="2026-01-01"
                value={draftFrom}
                onChangeText={(v) => { setDraftFrom(v); setValidationError(null); }}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                accessibilityLabel="From date"
              />
              <Text style={[styles.formLabel, { marginTop: 12 }]}>To (YYYY-MM-DD)</Text>
              <TextInput
                style={styles.formInput}
                placeholder="2026-12-31"
                value={draftTo}
                onChangeText={(v) => { setDraftTo(v); setValidationError(null); }}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                accessibilityLabel="To date"
              />
              {validationError && <Text style={styles.formError}>{validationError}</Text>}
            </View>
          )}

          <View style={styles.bottomPad} />
        </ScrollView>

        <View style={styles.filterApplyRow}>
          <Pressable style={styles.filterApplyBtn} onPress={handleApply} accessibilityLabel="Apply filters">
            <Text style={styles.filterApplyBtnText}>Apply filters</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

// ── TransactionsScreen ────────────────────────────────────────────────────────

export default function TransactionsScreen() {
  const { session } = useAuth();
  const router = useRouter();
  const [pendingCaptureCount, setPendingCaptureCount] = useState(0);
  const [transactions, setTransactions] = useState<TransactionJSON[]>([]);
  const [accounts, setAccounts] = useState<AccountJSON[]>([]);
  const [categories, setCategories] = useState<CategoryJSON[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<TransactionJSON | null>(null);
  const [detailTransaction, setDetailTransaction] = useState<TransactionJSON | null>(null);
  const [filterAccountId, setFilterAccountId] = useState<string | null>(null);
  const [filterCategoryId, setFilterCategoryId] = useState<string | null>(null);
  const [filterDateMode, setFilterDateMode] = useState<DateFilterMode>("all");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [showFilterSheet, setShowFilterSheet] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  function clearFilters() {
    setFilterAccountId(null);
    setFilterCategoryId(null);
    setFilterDateMode("all");
    setFilterFrom("");
    setFilterTo("");
    load(true, DEFAULT_FILTERS);
  }

  function handleEditRequest(t: TransactionJSON) {
    setEditingTransaction(t);
  }

  function handleDeleteRequest(t: TransactionJSON) {
    Alert.alert(
      "Delete transaction?",
      t.is_itemized
        ? `"${t.merchant ?? "This purchase"}" and its items will be removed. Any linked refund account movements will also be reversed. This cannot be undone.`
        : t.refund_of_item_id
          ? "The refund will be removed and the credited account balance reversed. This cannot be undone."
          : `"${t.merchant ?? t.item_name ?? typeLabel(t.type)}" will be removed. This cannot be undone.`,
      [
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              await api.deleteTransaction(t.id, session!.accessToken);
              load(true);
            } catch (e) {
              setError(e instanceof Error ? e.message : "Failed to delete transaction.");
            }
          },
        },
        { text: "Cancel", style: "cancel" },
      ],
    );
  }

  const load = useCallback(
    async (silent = false, overrideFilters?: ActiveFilters) => {
      if (!session) return;
      if (!silent) setLoading(true);
      setError(null);
      const f = overrideFilters ?? {
        accountId: filterAccountId,
        categoryId: filterCategoryId,
        dateMode: filterDateMode,
        from: filterFrom,
        to: filterTo,
      };
      const dateRange = getDateRange(f.dateMode, f.from, f.to);
      try {
        const [txRes, pmRes, accountsRes, categoriesRes, captureRes] = await Promise.all([
          api.getTransactions(session.accessToken, {
            limit: 100,
            account_id: f.accountId ?? undefined,
            category_id: f.categoryId ?? undefined,
            ...dateRange,
          }),
          api.getPrivacyMode(session.accessToken),
          api.getAccounts(session.accessToken),
          api.getCategories(session.accessToken),
          api.listCaptureCandidates(session.accessToken).catch(() => ({ candidates: [] })),
        ]);
        setTransactions(txRes.transactions);
        setPrivacyMode(pmRes.enabled);
        setAccounts(accountsRes.accounts);
        setCategories(categoriesRes.categories);
        setPendingCaptureCount(captureRes.candidates.length);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load transactions.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [session, filterAccountId, filterCategoryId, filterDateMode, filterFrom, filterTo],
  );

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    load(true);
  }, [load]);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#7C3AED" />
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorText}>{error}</Text>
      </View>
    );
  }

  const filteredTransactions = searchQuery.trim()
    ? transactions.filter((tx) => {
        const q = searchQuery.toLowerCase();
        return (
          tx.merchant?.toLowerCase().includes(q) ||
          tx.item_name?.toLowerCase().includes(q) ||
          tx.description?.toLowerCase().includes(q) ||
          tx.category_name?.toLowerCase().includes(q)
        );
      })
    : transactions;
  const sections = buildSections(filteredTransactions);
  const items = flatten(sections);
  const currentFilters: ActiveFilters = {
    accountId: filterAccountId,
    categoryId: filterCategoryId,
    dateMode: filterDateMode,
    from: filterFrom,
    to: filterTo,
  };
  const activeFilterCount = countActiveFilters(currentFilters);
  const activeAccountName = filterAccountId
    ? (accounts.find((a) => a.id === filterAccountId)?.name ?? "Account")
    : null;

  return (
    <View style={styles.container}>
      <Text style={styles.screenTitle}>Transactions</Text>

      {/* Capture review banner — shown only when pending candidates exist */}
      {pendingCaptureCount > 0 && (
        <TouchableOpacity
          onPress={() => router.push("/(protected)/capture-inbox")}
          style={{
            marginHorizontal: 16,
            marginBottom: 8,
            backgroundColor: "#F5F0FF",
            borderRadius: 10,
            padding: 12,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
          accessibilityRole="button"
          accessibilityLabel={`${pendingCaptureCount} captured transaction${pendingCaptureCount !== 1 ? "s" : ""} pending review`}
        >
          <Text style={{ color: "#7C3AED", fontSize: 14, fontWeight: "600" }}>
            📲 {pendingCaptureCount} captured transaction{pendingCaptureCount !== 1 ? "s" : ""} to review
          </Text>
          <Text style={{ color: "#7C3AED", fontSize: 14 }}>›</Text>
        </TouchableOpacity>
      )}

      {/* Search bar */}
      <View style={styles.searchBar}>
        <TextInput
          style={styles.searchInput}
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search merchant, category…"
          placeholderTextColor="#9CA3AF"
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search transactions"
        />
        {searchQuery.length > 0 && (
          <TouchableOpacity onPress={() => setSearchQuery("")} style={styles.searchClear} accessibilityLabel="Clear search">
            <Text style={styles.searchClearText}>✕</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Filter bar */}
      <View style={styles.filterBar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterBarContent}
        >
          <TouchableOpacity
            style={[styles.filterChip, filterAccountId !== null && styles.filterChipActive]}
            onPress={() => setShowFilterSheet(true)}
            accessibilityLabel={`Account filter: ${activeAccountName ?? "All accounts"}`}
          >
            <Text style={[styles.filterChipText, filterAccountId !== null && styles.filterChipTextActive]}>
              {activeAccountName ?? "All accounts"}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.filterChip, filterDateMode !== "all" && styles.filterChipActive]}
            onPress={() => setShowFilterSheet(true)}
            accessibilityLabel={`Date filter: ${dateFilterLabel(filterDateMode, filterFrom, filterTo)}`}
          >
            <Text style={[styles.filterChipText, filterDateMode !== "all" && styles.filterChipTextActive]}>
              {dateFilterLabel(filterDateMode, filterFrom, filterTo)}
            </Text>
          </TouchableOpacity>

          {activeFilterCount > 0 && (
            <TouchableOpacity
              style={styles.filterClearChip}
              onPress={clearFilters}
              accessibilityLabel="Clear all filters"
            >
              <Text style={styles.filterClearChipText}>✕ Clear</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </View>

      {items.length === 0 ? (
        <View style={styles.center}>
          {activeFilterCount > 0 ? (
            <>
              <Text style={styles.emptyText}>No transactions found.</Text>
              <Text style={styles.emptySub}>Try adjusting or clearing your filters.</Text>
            </>
          ) : (
            <>
              <Text style={styles.emptyText}>No transactions yet.</Text>
              <Text style={styles.emptySub}>Add your first expense or income to get started.</Text>
            </>
          )}
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item, idx) =>
            item.type === "header"
              ? `header-${item.label}`
              : `row-${item.transaction.id}-${idx}`
          }
          renderItem={({ item }) => {
            if (item.type === "header") {
              return <Text style={styles.dateHeader}>{item.label}</Text>;
            }
            return (
              <TransactionRow
                transaction={item.transaction}
                privacyMode={privacyMode}
                onPress={setDetailTransaction}
                onEdit={handleEditRequest}
                onDelete={handleDeleteRequest}
              />
            );
          }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#7C3AED" />
          }
          contentContainerStyle={styles.list}
        />
      )}

      {/* FAB */}
      <Pressable
        style={styles.fab}
        onPress={() => setShowAdd(true)}
        accessibilityLabel="Add transaction"
      >
        <Text style={styles.fabIcon}>+</Text>
      </Pressable>

      {showAdd && (
        <AddTransactionModal
          visible={showAdd}
          onClose={() => setShowAdd(false)}
          onSaved={() => {
            setShowAdd(false);
            load(true);
          }}
          accounts={accounts}
          categories={categories}
          accessToken={session?.accessToken ?? ""}
          onManageCategories={() => router.push("/(protected)/settings/categories")}
        />
      )}

      {editingTransaction && (
        <EditTransactionModal
          visible={true}
          transaction={editingTransaction}
          onClose={() => setEditingTransaction(null)}
          onSaved={() => {
            setEditingTransaction(null);
            load(true);
          }}
          accounts={accounts}
          categories={categories}
          accessToken={session?.accessToken ?? ""}
        />
      )}

      {detailTransaction ? (
        <TransactionDetailsModal
          visible={true}
          transaction={detailTransaction}
          accounts={accounts}
          privacyMode={privacyMode}
          accessToken={session?.accessToken ?? ""}
          onClose={() => setDetailTransaction(null)}
          onEdit={() => {
            setEditingTransaction(detailTransaction);
            setDetailTransaction(null);
          }}
          onMutated={() => load(true)}
        />
      ) : null}

      <FilterSheet
        visible={showFilterSheet}
        onClose={() => setShowFilterSheet(false)}
        onApply={(newFilters) => {
          setFilterAccountId(newFilters.accountId);
          setFilterCategoryId(newFilters.categoryId);
          setFilterDateMode(newFilters.dateMode);
          setFilterFrom(newFilters.from);
          setFilterTo(newFilters.to);
          setShowFilterSheet(false);
          load(true, newFilters);
        }}
        onClear={() => {
          setShowFilterSheet(false);
          clearFilters();
        }}
        accounts={accounts}
        categories={categories}
        initialFilters={currentFilters}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F5F5F5" },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24 },
  screenTitle: {
    fontSize: 24,
    fontWeight: "700",
    color: "#111",
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 12,
    backgroundColor: "#F5F5F5",
  },
  // Search bar
  searchBar: {
    marginHorizontal: 16,
    marginBottom: 8,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E0E0E0",
    paddingHorizontal: 12,
    height: 40,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: "#737373",
    height: 40,
  },
  searchClear: { padding: 4 },
  searchClearText: { fontSize: 12, color: "#999" },
  // Filter bar
  filterBar: { backgroundColor: "#F5F5F5", paddingVertical: 6, paddingBottom: 8 },
  filterBarContent: { paddingHorizontal: 16, gap: 8, flexDirection: "row", alignItems: "center" },
  filterChip: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#D0D0D0",
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: "#fff",
  },
  filterChipActive: { borderColor: "#7C3AED", backgroundColor: "#FAF5FF" },
  filterChipText: { fontSize: 13, color: "#555" },
  filterChipTextActive: { color: "#7C3AED", fontWeight: "600" as const },
  filterClearChip: {
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: "#EDE9FE",
  },
  filterClearChipText: { fontSize: 13, color: "#7C3AED", fontWeight: "600" as const },
  // Filter sheet
  filterApplyRow: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: "#eee",
    backgroundColor: "#fff",
  },
  filterApplyBtn: {
    backgroundColor: "#7C3AED",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center" as const,
  },
  filterApplyBtnText: { color: "#fff", fontSize: 16, fontWeight: "600" as const },
  filterClearAllText: { color: "#DC2626", fontWeight: "600" as const },
  list: { paddingHorizontal: 16, paddingBottom: 96 },
  dateHeader: {
    fontSize: 13,
    fontWeight: "600",
    color: "#888",
    letterSpacing: 0.4,
    paddingTop: 20,
    paddingBottom: 6,
    textTransform: "uppercase",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 8,
  },
  rowLeft: { flex: 1, marginRight: 12 },
  rowLabel: { fontSize: 15, fontWeight: "600", color: "#111" },
  rowSub: { fontSize: 12, color: "#888", marginTop: 2 },
  rowAmount: { fontSize: 15, fontWeight: "700" },
  credit: { color: "#16A34A" },
  debit: { color: "#DC2626" },
  errorText: { fontSize: 15, color: "#DC2626", textAlign: "center" },
  emptyText: { fontSize: 17, fontWeight: "600", color: "#333", textAlign: "center" },
  emptySub: { fontSize: 14, color: "#888", textAlign: "center", marginTop: 8 },
  // FAB
  fab: {
    position: "absolute",
    bottom: 24,
    right: 24,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#7C3AED",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#7C3AED",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 6,
  },
  fabIcon: { color: "#fff", fontSize: 28, fontWeight: "300", lineHeight: 32 },
  // Modal
  modalWrapper: { flex: 1, backgroundColor: "#fff" },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
  },
  modalTitle: { fontSize: 17, fontWeight: "600", color: "#111" },
  modalCancelBtn: { padding: 4 },
  modalCancelText: { fontSize: 16, color: "#888" },
  modalSaveBtn: { padding: 4 },
  modalSaveText: { fontSize: 16, color: "#7C3AED", fontWeight: "600" },
  dimmed: { opacity: 0.5 },
  modalBody: { flex: 1, paddingHorizontal: 16 },
  typeTabs: {
    flexDirection: "row",
    marginVertical: 16,
    borderRadius: 10,
    backgroundColor: "#F3F3F3",
    padding: 4,
  },
  typeTab: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
  },
  typeTabActive: { backgroundColor: "#fff", shadowColor: "#000", shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  typeTabText: { fontSize: 15, fontWeight: "500", color: "#888" },
  typeTabActiveText: { color: "#111", fontWeight: "600" },
  formGroup: { marginBottom: 20 },
  formLabel: { fontSize: 13, fontWeight: "600", color: "#888", marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.4 },
  formInput: {
    borderWidth: 1,
    borderColor: "#E0E0E0",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: "#111",
    backgroundColor: "#FAFAFA",
  },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E0E0E0",
    marginBottom: 6,
    backgroundColor: "#FAFAFA",
  },
  pickerRowSelected: { borderColor: "#7C3AED", backgroundColor: "#FAF5FF" },
  pickerRowText: { fontSize: 15, color: "#555" },
  pickerRowTextSelected: { color: "#7C3AED", fontWeight: "600" },
  checkmark: { color: "#7C3AED", fontWeight: "700", fontSize: 16 },
  emptyPicker: { fontSize: 14, color: "#888", fontStyle: "italic" },
  formError: { fontSize: 14, color: "#DC2626", marginBottom: 12, textAlign: "center" },
  bottomPad: { height: 48 },
});

import { z } from "zod";
import {
  componentKnowledgeFromEntries,
  getEpfoAccountOverview,
  getVehicle,
  listAccounts,
  listFuelEntries,
  listMaintenanceRecords,
  listVehicleDocuments,
  listVehicleExpenses,
  listVehicleReminders,
  type McpAuthContext,
} from "@spencare/domain-application";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runScopedTool } from "../helpers.js";

/*
 * The result keys below are chosen from PROVIDER_FIELD_POLICY: an undeclared
 * container key would mask its whole subtree, ids included, under Privacy Mode.
 * VIN, document reference numbers, storage paths, coordinates and EPFO member
 * ids are deliberately not returned.
 */

const limitSchema = z.number().int().min(1).max(500).optional();

export function registerVehicleEpfoReadTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "getVehicleDetails",
    {
      description:
        "Get one vehicle's history with the record ids needed by the vehicle write tools. entries = fuel fill-ups (entryId), payments = non-fuel expenses (expenseId), records = maintenance (recordId), items = documents (documentId), rows = open reminders (reminderId). odometer values are tenths of odometerUnit; fuelQuantityMl is millilitres; money is in minor units. Lists are newest first, up to `limit` each (default 50). Supply vehicleId from listVehicles.",
      inputSchema: { vehicleId: z.string().uuid(), limit: limitSchema },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "getVehicleDetails", "read", async () => {
        const { vehicleId, limit = 50 } = rawInput as { vehicleId: string; limit?: number };
        const vehicle = await getVehicle(ctx, vehicleId);
        if (!vehicle) return { code: "record_not_found", message: "That vehicle wasn't found." };
        const [fillups, expenses, maintenance, documents, reminders] = await Promise.all([
          listFuelEntries(ctx, { vehicleId, limit: limit + 1 }),
          listVehicleExpenses(ctx, vehicleId),
          listMaintenanceRecords(ctx, vehicleId),
          listVehicleDocuments(ctx, vehicleId),
          listVehicleReminders(ctx, vehicleId),
        ]);
        return {
          id: vehicle.id,
          name: vehicle.name,
          type: vehicle.vehicle_type,
          status: vehicle.status,
          make: vehicle.make,
          model: vehicle.model,
          registrationNumber: vehicle.registration_number,
          fuelType: vehicle.fuel_type,
          odometerUnit: vehicle.odometer_unit,
          fuelUnit: vehicle.fuel_unit,
          currentOdometer: vehicle.current_odometer,
          hasMore: [fillups, expenses, maintenance, documents, reminders].some((list) => list.length > limit),
          entries: fillups.slice(0, limit).map((row) => ({
            id: row.id,
            occurredAt: row.occurred_at,
            odometer: row.odometer,
            fuelQuantityMl: row.fuel_quantity_ml,
            totalCostMinor: row.total_cost_minor,
            pricePerUnitMinor: row.price_per_unit_minor,
            currency: row.currency,
            fuelType: row.fuel_type,
            isFullTank: row.is_full_tank,
            isMissed: row.is_missed,
            excludeDistance: row.exclude_distance,
            stationName: row.station_name,
            city: row.city,
            note: row.notes,
            transactionId: row.transaction_id,
          })),
          payments: expenses.slice(0, limit).map((row) => ({
            id: row.id,
            occurredAt: row.occurred_at,
            amountMinor: row.amount_minor,
            currency: row.currency,
            category: row.expense_category,
            description: row.description,
            vendor: row.vendor,
            odometer: row.odometer,
            note: row.notes,
            transactionId: row.transaction_id,
          })),
          records: maintenance.slice(0, limit).map((row) => ({
            id: row.id,
            title: row.title,
            category: row.maintenance_category,
            status: row.status,
            servicedAt: row.serviced_at,
            odometer: row.odometer,
            costMinor: row.cost_minor,
            currency: row.currency,
            vendor: row.vendor,
            nextDueDate: row.next_due_date,
            nextDueOdometer: row.next_due_odometer,
            note: row.notes,
            transactionId: row.transaction_id,
          })),
          items: documents.slice(0, limit).map((row) => ({
            id: row.id,
            type: row.document_type,
            title: row.title,
            issuer: row.issuer,
            issueDate: row.issue_date,
            expiryDate: row.expiry_date,
            status: row.status,
          })),
          rows: reminders.slice(0, limit).map((row) => ({
            id: row.id,
            type: row.reminder_type,
            title: row.title,
            dueDate: row.due_date,
            dueOdometer: row.due_odometer,
          })),
        };
      }),
  );

  server.registerTool(
    "getEpfoOverview",
    {
      description:
        "Get the user's EPFO (provident fund) accounts with the ids needed by the EPFO write tools. For each account: balance (ledger-derived, minor units; a null component is unknown, not zero), records = employments (employmentId), plans = contribution profiles, entries = latest ledger entries (newest first, up to `limit`, default 20). Optionally pass one accountId.",
      inputSchema: { accountId: z.string().uuid().optional(), limit: limitSchema },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "getEpfoOverview", "read", async () => {
        const { accountId, limit = 20 } = (rawInput ?? {}) as { accountId?: string; limit?: number };
        const accounts = (await listAccounts(ctx)).filter(
          (account) => account.type === "epfo" && (!accountId || account.id === accountId.toLowerCase()),
        );
        if (accountId && accounts.length === 0) {
          return { code: "record_not_found", message: "That EPFO account wasn't found." };
        }
        return {
          accounts: await Promise.all(
            accounts.map(async (account) => {
              const overview = await getEpfoAccountOverview(ctx, account.id);
              const known = componentKnowledgeFromEntries(overview.entries);
              const { balance } = overview;
              return {
                id: account.id,
                name: account.name,
                currency: account.currency,
                balance: {
                  totalMinor: balance.totalMinor,
                  openingBalanceMinor: known.openingBalance ? balance.openingBalanceMinor : null,
                  employeeEpfMinor: known.employeeEpf ? balance.employeeEpfMinor : null,
                  employerEpfMinor: known.employerEpf ? balance.employerEpfMinor : null,
                  epsMinor: known.eps ? balance.epsMinor : null,
                  interestMinor: known.interest ? balance.interestMinor : null,
                  adjustmentsMinor: known.adjustments ? balance.adjustmentsMinor : null,
                  transferNetMinor: balance.transferNetMinor,
                  withdrawalNetMinor: balance.withdrawalNetMinor,
                },
                hasMore: overview.entries.length > limit,
                records: overview.employments.map((row) => ({
                  id: row.id,
                  name: row.employer_name,
                  status: row.is_active ? "active" : "ended",
                  periodStart: row.start_date,
                  periodEnd: row.end_date,
                })),
                plans: overview.contributionProfiles.map((row) => ({
                  id: row.id,
                  employmentId: row.employment_id,
                  kind: row.kind,
                  type: row.mode,
                  status: row.is_active ? "active" : "replaced",
                  amountMinor: row.amount_minor,
                  percentNum: row.percent_num,
                  percentDen: row.percent_den,
                  baseAmountMinor: row.base_amount_minor,
                  effectiveFrom: row.effective_from,
                  effectiveTo: row.effective_to,
                })),
                entries: overview.entries.slice(0, limit).map((row) => ({
                  id: row.id,
                  employmentId: row.employmentId,
                  type: row.entryType,
                  amountMinor: row.amountMinor,
                  currency: row.currency,
                  occurredAt: row.occurredAt,
                  source: row.source,
                  description: row.description,
                })),
              };
            }),
          ),
        };
      }),
  );
}

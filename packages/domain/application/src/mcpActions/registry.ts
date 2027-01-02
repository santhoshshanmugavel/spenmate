import type { AnyMcpAction } from "./types.js";
import { vehicleActions } from "./modules/vehicles.js";
import { epfoActions } from "./modules/epfo.js";
import { creditRelationshipActions } from "./modules/creditRelationships.js";
import { accountActions } from "./modules/accounts.js";
import { refundActions } from "./modules/refunds.js";
import { goalBillActions } from "./modules/goalsBills.js";
import { commitmentActions } from "./modules/commitments.js";
import { budgetActions } from "./modules/budgets.js";
import { preferenceActions } from "./modules/preferences.js";

/** Every registry-executed MCP write. The MCP server registers exactly this list. */
export const MCP_ACTIONS: readonly AnyMcpAction[] = [
  ...vehicleActions,
  ...epfoActions,
  ...creditRelationshipActions,
  ...accountActions,
  ...refundActions,
  ...goalBillActions,
  ...commitmentActions,
  ...budgetActions,
  ...preferenceActions,
];

export function findMcpAction(name: string): AnyMcpAction | undefined {
  return MCP_ACTIONS.find((action) => action.name === name);
}

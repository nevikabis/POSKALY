/**
 * The rules for branches and registers, as pure decisions over loaded facts,
 * so tests pin them and the services read them in one place.
 *
 *  1. There is always exactly one default branch, and it is active: the
 *     default moves by making another branch the default, never by switching
 *     it off or unsetting it.
 *  2. A branch or register that anything refers to is not deleted (its sales,
 *     stock, sessions, staff assignments would point at nothing); it is
 *     switched off instead, which keeps its history readable.
 *  3. A register stands at an active branch that sells over a counter, and
 *     stays at the branch it was made for: its sessions and sales are that
 *     branch's.
 *  4. Creating, deleting and re-defaulting branches is for an account that
 *     works at every branch; one scoped to some branches edits only those.
 */

export type Decision = { allowed: true } | { allowed: false; reason: string };

const allowed: Decision = { allowed: true };
const refuse = (reason: string): Decision => ({ allowed: false, reason });

export interface BranchState {
  isDefault: boolean;
  isActive: boolean;
}

/** A change to a branch's default and active flags. */
export function decideBranchFlags(
  current: BranchState,
  next: { isDefault?: boolean; isActive?: boolean },
): Decision {
  const isDefault = next.isDefault ?? current.isDefault;
  const isActive = next.isActive ?? current.isActive;
  if (current.isDefault && !isDefault) {
    return refuse("Make another branch the default first");
  }
  if (isDefault && !isActive) {
    return current.isDefault
      ? refuse("The default branch cannot be switched off; make another branch the default first")
      : refuse("Switch the branch on before making it the default");
  }
  return allowed;
}

/** What still points at a branch or register, by what it is. */
export type References = Record<string, number>;

export function totalReferences(references: References): number {
  return Object.values(references).reduce((sum, count) => sum + count, 0);
}

export function decideBranchDeletion(branch: BranchState, references: References): Decision {
  if (branch.isDefault) {
    return refuse("The default branch cannot be deleted; make another branch the default first");
  }
  if (totalReferences(references) > 0) {
    return refuse(
      `This branch is still in use (${describeReferences(references)}). Switch it off instead.`,
    );
  }
  return allowed;
}

export function decideRegisterDeletion(references: References): Decision {
  if (totalReferences(references) > 0) {
    return refuse(
      `This register is still in use (${describeReferences(references)}). Switch it off instead.`,
    );
  }
  return allowed;
}

/** Where a register may stand: an active branch that sells over a counter. */
export function decideRegisterPlacement(
  branch: { isActive: boolean; sellsAtCounter: boolean } | null,
): Decision {
  if (!branch) return refuse("That branch does not exist");
  if (!branch.isActive) return refuse("That branch is switched off");
  if (!branch.sellsAtCounter) return refuse("That branch does not sell over a counter");
  return allowed;
}

/** Whether an account may add, delete or re-default branches: one that works at every branch. */
export function decideBranchAdministration(scope: { locationIds: readonly string[] | null }): Decision {
  return scope.locationIds === null
    ? allowed
    : refuse("Only someone who works at every branch can add, delete or re-default branches");
}

/**
 * Kiosk mode: which branch a branch sells stock from. A branch with stock of
 * its own sells its own (no source); one without may name an active branch
 * that holds stock, never itself. Without a source it sells only what keeps
 * no stock (services, untracked items).
 */
export function decideStockSource(
  branch: { id?: string; stocksInventory: boolean },
  source: { id: string; isActive: boolean; stocksInventory: boolean } | null,
): Decision {
  if (!source) return allowed;
  if (branch.stocksInventory) return refuse("A branch that holds its own stock sells from it");
  if (branch.id && source.id === branch.id) return refuse("A branch cannot sell from itself");
  if (!source.isActive) return refuse("That branch is switched off");
  if (!source.stocksInventory) return refuse("That branch holds no stock of its own");
  return allowed;
}

/**
 * A branch that kiosks sell from keeps holding stock and stays on: switching
 * it off, or its stock off, would leave their tills selling from nowhere.
 */
export function decideStockSourceFlags(
  next: { isActive?: boolean; stocksInventory?: boolean },
  dependents: number,
): Decision {
  if (dependents === 0) return allowed;
  if (next.isActive === false || next.stocksInventory === false) {
    return refuse(
      `${dependents === 1 ? "A branch sells" : `${dependents} branches sell`} from this branch's stock. Point ${dependents === 1 ? "it" : "them"} at another branch first.`,
    );
  }
  return allowed;
}

/** "3 registers, 2 staff assignments": what a refusal names. */
export function describeReferences(references: References): string {
  return Object.entries(references)
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${count} ${what}`)
    .join(", ");
}

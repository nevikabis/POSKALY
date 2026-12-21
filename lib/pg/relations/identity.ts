import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the identity domain's tables, read by `db.query`. See
 * ./index.ts for the rules every part follows. A relation into another
 * domain's table (a staff member's branches and tills) sits beside its
 * foreign key, as the rest do.
 */
export const identityRelations = defineRelationsPart(schema, (r) => ({
  users: {
    role: r.one.roles({ from: r.users.roleId, to: r.roles._id }),
    extraRoles: r.many.userExtraRoles({ from: r.users.id, to: r.userExtraRoles.userId }),
    locations: r.many.userLocations({ from: r.users.id, to: r.userLocations.userId }),
    registers: r.many.userRegisters({ from: r.users.id, to: r.userRegisters.userId }),
    branchRoles: r.many.userBranchRoles({ from: r.users.id, to: r.userBranchRoles.userId }),
    sessions: r.many.authSessions({ from: r.users.id, to: r.authSessions.userId }),
    accounts: r.many.authAccounts({ from: r.users.id, to: r.authAccounts.userId }),
    twoFactors: r.many.authTwoFactors({ from: r.users.id, to: r.authTwoFactors.userId }),
    notifications: r.many.notifications({ from: r.users.id, to: r.notifications.userId }),
    passwordResets: r.many.passwordResets({ from: r.users.id, to: r.passwordResets.userId }),
    createdKiosks: r.many.kiosks({ from: r.users.id, to: r.kiosks.createdBy }),
    claimedKioskOrders: r.many.kioskOrders({ from: r.users.id, to: r.kioskOrders.claimedBy }),
    handedOverKioskOrders: r.many.kioskOrders({ from: r.users.id, to: r.kioskOrders.handedOverBy }),
    cancelledKioskOrders: r.many.kioskOrders({ from: r.users.id, to: r.kioskOrders.cancelledBy }),
  },
  userLocations: {
    user: r.one.users({ from: r.userLocations.userId, to: r.users.id, optional: false }),
    location: r.one.locations({ from: r.userLocations.locationId, to: r.locations._id, optional: false }),
  },
  userRegisters: {
    user: r.one.users({ from: r.userRegisters.userId, to: r.users.id, optional: false }),
    register: r.one.registers({ from: r.userRegisters.registerId, to: r.registers._id, optional: false }),
  },
  userExtraRoles: {
    user: r.one.users({ from: r.userExtraRoles.userId, to: r.users.id, optional: false }),
    role: r.one.roles({ from: r.userExtraRoles.roleId, to: r.roles._id, optional: false }),
  },
  userBranchRoles: {
    user: r.one.users({ from: r.userBranchRoles.userId, to: r.users.id, optional: false }),
    role: r.one.roles({ from: r.userBranchRoles.roleId, to: r.roles._id, optional: false }),
    location: r.one.locations({ from: r.userBranchRoles.locationId, to: r.locations._id, optional: false }),
  },
  authSessions: {
    user: r.one.users({ from: r.authSessions.userId, to: r.users.id, optional: false }),
  },
  authAccounts: {
    user: r.one.users({ from: r.authAccounts.userId, to: r.users.id, optional: false }),
  },
  authTwoFactors: {
    user: r.one.users({ from: r.authTwoFactors.userId, to: r.users.id, optional: false }),
  },
  roles: {
    /** Holders of it as their main role; `extraHolders` and `branchHolders` are the other two ways to hold it. */
    holders: r.many.users({ from: r.roles._id, to: r.users.roleId }),
    extraHolders: r.many.userExtraRoles({ from: r.roles._id, to: r.userExtraRoles.roleId }),
    branchHolders: r.many.userBranchRoles({ from: r.roles._id, to: r.userBranchRoles.roleId }),
  },
  auditLogs: {
    /** The actor; none for what no one signed in did (a failed sign-in for an unknown email). */
    user: r.one.users({ from: r.auditLogs.userId, to: r.users.id }),
  },
  notifications: {
    user: r.one.users({ from: r.notifications.userId, to: r.users.id, optional: false }),
  },
  passwordResets: {
    user: r.one.users({ from: r.passwordResets.userId, to: r.users.id, optional: false }),
  },
  phoneOtps: {
    user: r.one.users({ from: r.phoneOtps.userId, to: r.users.id }),
  },
  // CRM 2 (docs/CRM_PLAN.md P49, P51).
  pushDevices: {
    user: r.one.users({ from: r.pushDevices.userId, to: r.users.id, optional: false }),
  },
  reportSchedules: {
    createdByUser: r.one.users({ from: r.reportSchedules.createdBy, to: r.users.id }),
  },
}));

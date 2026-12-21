import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the HR domain's tables (docs/HRM_PLAN.md §4.1), read by
 * `db.query`. See ./index.ts for the rules every part follows.
 *
 * Into another domain's tables: a branch is `location` (or `homeLocation`,
 * `accountLocation`, after its column), an account `account`, a login `user`.
 * The "who did it" columns have none: the name beside each id is what the
 * screens show.
 */
export const hrRelations = defineRelationsPart(schema, (r) => ({
  hrDepartments: {
    employees: r.many.employees({ from: r.hrDepartments._id, to: r.employees.departmentId }),
  },
  employees: {
    user: r.one.users({ from: r.employees.userId, to: r.users.id }),
    department: r.one.hrDepartments({ from: r.employees.departmentId, to: r.hrDepartments._id }),
    manager: r.one.employees({ from: r.employees.managerId, to: r.employees._id, alias: "employee_manager" }),
    reports: r.many.employees({ from: r.employees._id, to: r.employees.managerId, alias: "employee_manager" }),
    homeLocation: r.one.locations({ from: r.employees.homeLocationId, to: r.locations._id, optional: false }),
    otherLocations: r.many.employeeLocations({ from: r.employees._id, to: r.employeeLocations.employeeId }),
    notes: r.many.employeeNotes({ from: r.employees._id, to: r.employeeNotes.employeeId }),
    documents: r.many.employeeDocuments({ from: r.employees._id, to: r.employeeDocuments.employeeId }),
    checklistItems: r.many.employeeChecklistItems({ from: r.employees._id, to: r.employeeChecklistItems.employeeId }),
    payRates: r.many.employeePayRates({ from: r.employees._id, to: r.employeePayRates.employeeId }),
    payItems: r.many.employeePayItems({ from: r.employees._id, to: r.employeePayItems.employeeId }),
    oneOffItems: r.many.employeeOneOffItems({ from: r.employees._id, to: r.employeeOneOffItems.employeeId }),
    advances: r.many.employeeAdvances({ from: r.employees._id, to: r.employeeAdvances.employeeId }),
  },
  employeeLocations: {
    employee: r.one.employees({ from: r.employeeLocations.employeeId, to: r.employees._id, optional: false }),
    location: r.one.locations({ from: r.employeeLocations.locationId, to: r.locations._id, optional: false }),
  },
  employeeNotes: {
    employee: r.one.employees({ from: r.employeeNotes.employeeId, to: r.employees._id, optional: false }),
  },
  employeeDocuments: {
    employee: r.one.employees({ from: r.employeeDocuments.employeeId, to: r.employees._id, optional: false }),
  },
  employeeChecklistItems: {
    employee: r.one.employees({ from: r.employeeChecklistItems.employeeId, to: r.employees._id, optional: false }),
  },
  hrShifts: {
    employee: r.one.employees({ from: r.hrShifts.employeeId, to: r.employees._id, optional: false }),
    location: r.one.locations({ from: r.hrShifts.locationId, to: r.locations._id, optional: false }),
    template: r.one.hrShiftTemplates({ from: r.hrShifts.templateId, to: r.hrShiftTemplates._id }),
  },
  hrShiftSwaps: {
    shift: r.one.hrShifts({ from: r.hrShiftSwaps.shiftId, to: r.hrShifts._id, optional: false, alias: "shift_swap_shift" }),
    toShift: r.one.hrShifts({ from: r.hrShiftSwaps.toShiftId, to: r.hrShifts._id, alias: "shift_swap_to_shift" }),
    fromEmployee: r.one.employees({ from: r.hrShiftSwaps.fromEmployeeId, to: r.employees._id, optional: false, alias: "shift_swap_from" }),
    toEmployee: r.one.employees({ from: r.hrShiftSwaps.toEmployeeId, to: r.employees._id, alias: "shift_swap_to" }),
  },
  hrTimeEntries: {
    employee: r.one.employees({ from: r.hrTimeEntries.employeeId, to: r.employees._id, optional: false }),
    location: r.one.locations({ from: r.hrTimeEntries.locationId, to: r.locations._id, optional: false }),
    register: r.one.registers({ from: r.hrTimeEntries.registerId, to: r.registers._id }),
    shift: r.one.hrShifts({ from: r.hrTimeEntries.shiftId, to: r.hrShifts._id }),
    payRun: r.one.payRuns({ from: r.hrTimeEntries.payRunId, to: r.payRuns._id }),
    breaks: r.many.hrTimeBreaks({ from: r.hrTimeEntries._id, to: r.hrTimeBreaks.timeEntryId }),
  },
  hrTimeBreaks: {
    timeEntry: r.one.hrTimeEntries({ from: r.hrTimeBreaks.timeEntryId, to: r.hrTimeEntries._id, optional: false }),
  },
  hrLeaveRequests: {
    employee: r.one.employees({ from: r.hrLeaveRequests.employeeId, to: r.employees._id, optional: false }),
    leaveType: r.one.hrLeaveTypes({ from: r.hrLeaveRequests.leaveTypeId, to: r.hrLeaveTypes._id, optional: false }),
  },
  hrLeaveLedger: {
    employee: r.one.employees({ from: r.hrLeaveLedger.employeeId, to: r.employees._id, optional: false }),
    leaveType: r.one.hrLeaveTypes({ from: r.hrLeaveLedger.leaveTypeId, to: r.hrLeaveTypes._id, optional: false }),
    request: r.one.hrLeaveRequests({ from: r.hrLeaveLedger.requestId, to: r.hrLeaveRequests._id }),
  },
  hrHolidays: {
    location: r.one.locations({ from: r.hrHolidays.locationId, to: r.locations._id }),
  },
  employeePayRates: {
    employee: r.one.employees({ from: r.employeePayRates.employeeId, to: r.employees._id, optional: false }),
  },
  employeePayItems: {
    employee: r.one.employees({ from: r.employeePayItems.employeeId, to: r.employees._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.employeePayItems.accountId, to: r.ledgerAccounts._id }),
  },
  employeeOneOffItems: {
    employee: r.one.employees({ from: r.employeeOneOffItems.employeeId, to: r.employees._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.employeeOneOffItems.accountId, to: r.ledgerAccounts._id }),
  },
  staffCommissionRates: {
    user: r.one.users({ from: r.staffCommissionRates.userId, to: r.users.id, optional: false }),
  },
  commissionRules: {
    role: r.one.roles({ from: r.commissionRules.roleId, to: r.roles._id }),
    user: r.one.users({ from: r.commissionRules.userId, to: r.users.id }),
  },
  payRuns: {
    location: r.one.locations({ from: r.payRuns.locationId, to: r.locations._id }),
    lines: r.many.payRunLines({ from: r.payRuns._id, to: r.payRunLines.payRunId }),
    payments: r.many.payRunPayments({ from: r.payRuns._id, to: r.payRunPayments.payRunId }),
  },
  payRunLines: {
    payRun: r.one.payRuns({ from: r.payRunLines.payRunId, to: r.payRuns._id, optional: false }),
    employee: r.one.employees({ from: r.payRunLines.employeeId, to: r.employees._id, optional: false }),
    location: r.one.locations({ from: r.payRunLines.locationId, to: r.locations._id, optional: false }),
    items: r.many.payRunItems({ from: r.payRunLines._id, to: r.payRunItems.payRunLineId }),
    payments: r.many.payRunPayments({ from: r.payRunLines._id, to: r.payRunPayments.payRunLineId }),
  },
  payRunItems: {
    line: r.one.payRunLines({ from: r.payRunItems.payRunLineId, to: r.payRunLines._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.payRunItems.accountId, to: r.ledgerAccounts._id }),
    advance: r.one.employeeAdvances({ from: r.payRunItems.advanceId, to: r.employeeAdvances._id }),
    oneOff: r.one.employeeOneOffItems({ from: r.payRunItems.oneOffId, to: r.employeeOneOffItems._id }),
  },
  payRunPayments: {
    payRun: r.one.payRuns({ from: r.payRunPayments.payRunId, to: r.payRuns._id, optional: false }),
    line: r.one.payRunLines({ from: r.payRunPayments.payRunLineId, to: r.payRunLines._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.payRunPayments.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.payRunPayments.accountLocationId, to: r.locations._id }),
  },
  payrollLiabilityPayments: {
    account: r.one.ledgerAccounts({ from: r.payrollLiabilityPayments.accountId, to: r.ledgerAccounts._id, optional: false, alias: "payroll_liability_payment_account" }),
    liabilityAccount: r.one.ledgerAccounts({ from: r.payrollLiabilityPayments.liabilityAccountId, to: r.ledgerAccounts._id, alias: "payroll_liability_payment_liability" }),
    accountLocation: r.one.locations({ from: r.payrollLiabilityPayments.accountLocationId, to: r.locations._id }),
  },
  employeeAdvances: {
    employee: r.one.employees({ from: r.employeeAdvances.employeeId, to: r.employees._id, optional: false }),
    paidAccount: r.one.ledgerAccounts({ from: r.employeeAdvances.paidAccountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.employeeAdvances.accountLocationId, to: r.locations._id }),
    recoveries: r.many.employeeAdvanceRecoveries({ from: r.employeeAdvances._id, to: r.employeeAdvanceRecoveries.advanceId }),
  },
  employeeAdvanceRecoveries: {
    advance: r.one.employeeAdvances({ from: r.employeeAdvanceRecoveries.advanceId, to: r.employeeAdvances._id, optional: false }),
    payRunItem: r.one.payRunItems({ from: r.employeeAdvanceRecoveries.payRunItemId, to: r.payRunItems._id }),
    account: r.one.ledgerAccounts({ from: r.employeeAdvanceRecoveries.accountId, to: r.ledgerAccounts._id }),
  },
  // HRM2 (docs/HRM2_PLAN.md §4.1). An approval's subject is found by its kind, so it has no relation.
  hrApprovals: {
    assignee: r.one.employees({ from: r.hrApprovals.assigneeEmployeeId, to: r.employees._id }),
  },
  hrAttendanceWaivers: {
    employee: r.one.employees({ from: r.hrAttendanceWaivers.employeeId, to: r.employees._id, optional: false }),
  },
  hrVariablePayTypes: {
    account: r.one.ledgerAccounts({ from: r.hrVariablePayTypes.accountId, to: r.ledgerAccounts._id }),
    entries: r.many.hrVariablePayEntries({ from: r.hrVariablePayTypes._id, to: r.hrVariablePayEntries.typeId }),
  },
  hrVariablePayEntries: {
    employee: r.one.employees({ from: r.hrVariablePayEntries.employeeId, to: r.employees._id, optional: false }),
    type: r.one.hrVariablePayTypes({ from: r.hrVariablePayEntries.typeId, to: r.hrVariablePayTypes._id, optional: false }),
    payRunItem: r.one.payRunItems({ from: r.hrVariablePayEntries.payRunItemId, to: r.payRunItems._id }),
  },
  hrBonusTemplates: {
    account: r.one.ledgerAccounts({ from: r.hrBonusTemplates.accountId, to: r.ledgerAccounts._id }),
  },
  hrTaxYears: {
    slabs: r.many.hrTaxSlabs({ from: r.hrTaxYears._id, to: r.hrTaxSlabs.taxYearId }),
  },
  hrTaxSlabs: {
    taxYear: r.one.hrTaxYears({ from: r.hrTaxSlabs.taxYearId, to: r.hrTaxYears._id, optional: false }),
  },
  employeeTaxDeclarations: {
    employee: r.one.employees({ from: r.employeeTaxDeclarations.employeeId, to: r.employees._id, optional: false }),
    taxYear: r.one.hrTaxYears({ from: r.employeeTaxDeclarations.taxYearId, to: r.hrTaxYears._id, optional: false }),
    document: r.one.employeeDocuments({ from: r.employeeTaxDeclarations.documentId, to: r.employeeDocuments._id }),
  },
  employeePfLedger: {
    employee: r.one.employees({ from: r.employeePfLedger.employeeId, to: r.employees._id, optional: false }),
    payRunItem: r.one.payRunItems({ from: r.employeePfLedger.payRunItemId, to: r.payRunItems._id }),
  },
  employeeGratuityLedger: {
    employee: r.one.employees({ from: r.employeeGratuityLedger.employeeId, to: r.employees._id, optional: false }),
    payRunItem: r.one.payRunItems({ from: r.employeeGratuityLedger.payRunItemId, to: r.payRunItems._id }),
  },
  hrPayChangeBatches: {
    changes: r.many.hrPayChanges({ from: r.hrPayChangeBatches._id, to: r.hrPayChanges.batchId }),
  },
  hrPayChanges: {
    employee: r.one.employees({ from: r.hrPayChanges.employeeId, to: r.employees._id, optional: false }),
    batch: r.one.hrPayChangeBatches({ from: r.hrPayChanges.batchId, to: r.hrPayChangeBatches._id }),
    appraisal: r.one.hrAppraisals({ from: r.hrPayChanges.appraisalId, to: r.hrAppraisals._id }),
    payRate: r.one.employeePayRates({ from: r.hrPayChanges.payRateId, to: r.employeePayRates._id }),
    arrearsOneOff: r.one.employeeOneOffItems({ from: r.hrPayChanges.arrearsOneOffId, to: r.employeeOneOffItems._id }),
  },
  employeeLetters: {
    employee: r.one.employees({ from: r.employeeLetters.employeeId, to: r.employees._id, optional: false }),
    template: r.one.hrLetterTemplates({ from: r.employeeLetters.templateId, to: r.hrLetterTemplates._id }),
    document: r.one.employeeDocuments({ from: r.employeeLetters.documentId, to: r.employeeDocuments._id }),
  },
  hrAppraisalCycles: {
    form: r.one.hrAppraisalForms({ from: r.hrAppraisalCycles.formId, to: r.hrAppraisalForms._id, optional: false }),
    appraisals: r.many.hrAppraisals({ from: r.hrAppraisalCycles._id, to: r.hrAppraisals.cycleId }),
  },
  hrAppraisals: {
    cycle: r.one.hrAppraisalCycles({ from: r.hrAppraisals.cycleId, to: r.hrAppraisalCycles._id, optional: false }),
    employee: r.one.employees({ from: r.hrAppraisals.employeeId, to: r.employees._id, optional: false, alias: "appraisal_employee" }),
    reviewer: r.one.employees({ from: r.hrAppraisals.reviewerEmployeeId, to: r.employees._id, alias: "appraisal_reviewer" }),
  },
  employeeTrainings: {
    employee: r.one.employees({ from: r.employeeTrainings.employeeId, to: r.employees._id, optional: false }),
    training: r.one.hrTrainings({ from: r.employeeTrainings.trainingId, to: r.hrTrainings._id, optional: false }),
    document: r.one.employeeDocuments({ from: r.employeeTrainings.documentId, to: r.employeeDocuments._id }),
  },
  hrJobOpenings: {
    location: r.one.locations({ from: r.hrJobOpenings.locationId, to: r.locations._id }),
    department: r.one.hrDepartments({ from: r.hrJobOpenings.departmentId, to: r.hrDepartments._id }),
    candidates: r.many.hrCandidates({ from: r.hrJobOpenings._id, to: r.hrCandidates.openingId }),
  },
  hrCandidates: {
    opening: r.one.hrJobOpenings({ from: r.hrCandidates.openingId, to: r.hrJobOpenings._id }),
    employee: r.one.employees({ from: r.hrCandidates.employeeId, to: r.employees._id }),
    events: r.many.hrCandidateEvents({ from: r.hrCandidates._id, to: r.hrCandidateEvents.candidateId }),
  },
  hrCandidateEvents: {
    candidate: r.one.hrCandidates({ from: r.hrCandidateEvents.candidateId, to: r.hrCandidates._id, optional: false }),
  },
  hrOpenShifts: {
    location: r.one.locations({ from: r.hrOpenShifts.locationId, to: r.locations._id, optional: false }),
    template: r.one.hrShiftTemplates({ from: r.hrOpenShifts.templateId, to: r.hrShiftTemplates._id }),
    claims: r.many.hrOpenShiftClaims({ from: r.hrOpenShifts._id, to: r.hrOpenShiftClaims.openShiftId }),
  },
  hrOpenShiftClaims: {
    openShift: r.one.hrOpenShifts({ from: r.hrOpenShiftClaims.openShiftId, to: r.hrOpenShifts._id, optional: false }),
    employee: r.one.employees({ from: r.hrOpenShiftClaims.employeeId, to: r.employees._id, optional: false }),
    shift: r.one.hrShifts({ from: r.hrOpenShiftClaims.shiftId, to: r.hrShifts._id }),
  },
  employeeAvailability: {
    employee: r.one.employees({ from: r.employeeAvailability.employeeId, to: r.employees._id, optional: false }),
  },
  hrExpenseClaims: {
    employee: r.one.employees({ from: r.hrExpenseClaims.employeeId, to: r.employees._id, optional: false }),
    location: r.one.locations({ from: r.hrExpenseClaims.locationId, to: r.locations._id, optional: false }),
    categoryAccount: r.one.ledgerAccounts({ from: r.hrExpenseClaims.categoryAccountId, to: r.ledgerAccounts._id, optional: false }),
    oneOff: r.one.employeeOneOffItems({ from: r.hrExpenseClaims.oneOffId, to: r.employeeOneOffItems._id }),
    expense: r.one.expenses({ from: r.hrExpenseClaims.expenseId, to: r.expenses._id }),
  },
}));

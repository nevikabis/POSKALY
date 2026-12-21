/**
 * Who reads branches and registers. Settings → Branches and → Registers
 * write them; the forms that offer a branch or a register (the staff form,
 * the register form) read them. A later module reads them through
 * `listLocations` / `listRegisters` behind its own permission.
 */
export const LOCATION_READ_PERMISSIONS: readonly string[] = [
  "settings.branches",
  "settings.registers",
  // Roles review 19: the staff list's branch filter and the staff form.
  "staff.view",
  "staff.create",
  "staff.edit",
];

export const REGISTER_READ_PERMISSIONS: readonly string[] = [
  "settings.registers",
  "settings.branches",
  "staff.view",
  "staff.create",
  "staff.edit",
];

/**
 * CLN-A (D-941): the keys whose work happens at a branch, so their holders read the branches they work at (their scope)
 * as a workplace: id, name, code, whether it is the default or switched off, its clock (`workplaceOf`). Without one of
 * LOCATION_READ_PERMISSIONS they get nothing more (no addresses, receipt text, tax numbers, geo-fence or tax groups).
 * The clinic's Visits, Lab and Queue pages, the calendar's and the queue's branch pickers read the branches this way:
 * a nurse, doctor, lab technician, desk or clinic manager holds none of the settings or staff keys.
 */
export const BRANCH_WORK_PERMISSIONS: readonly string[] = [
  "appointments.view",
  "queue.operate",
  "queue.manage",
  "clinic.view_records",
  "clinic.record_vitals",
  "clinic.write_notes",
  "clinic.order_tests",
  "clinic.lab_results",
  "clinic.settlements",
];

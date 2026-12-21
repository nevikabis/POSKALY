"use client";

import type { ReactNode } from "react";
import { EmployeeTimesheetView } from "@/components/hr/attendance/employee-timesheet";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";

/**
 * An employee's Time tab (§4.4): their hours in a period, day by day, with
 * every time entry; a manager adds, changes, confirms and approves here.
 */
export function EmployeeTimeTab({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  return <EmployeeTimesheetView employeeId={employeeId} permissions={permissions} />;
}

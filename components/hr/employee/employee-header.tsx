"use client";

import { useLocale, useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { RecordHeader } from "@/components/common/record-header";
import { EmployeeStatusBadge, employmentTypeLabel, formatDay, useEmployee, useEmployeeLookups } from "@/components/hr/employees/employee-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * The head of an employee's file (B2, S-C-8, S-C-9): the person's name as the title (not "Employee"), a colour avatar,
 * their status, and one line of who and where, with what is empty left out. The facts that used to fill a six-cell stat
 * strip on the Overview (number, department, branch, employment, start) live in that line instead.
 */
export function EmployeeHeader({ employeeId }: { employeeId: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { employee } = useEmployee(employeeId);
  const { branches } = useEmployeeLookups();
  if (!employee) return <PageHeader title={tSafe("hr.common.pages.employee.title", "Employee")} />;
  const branchName = branches.find((branch) => branch.id === employee.homeLocationId)?.name;
  return (
    <RecordHeader
      title={employee.name}
      avatar={{ name: employee.name }}
      status={<EmployeeStatusBadge status={employee.status} />}
      meta={[
        employee.code,
        employee.jobTitle,
        employee.departmentName,
        branchName,
        employmentTypeLabel(tSafe, employee.employmentType),
        tSafe("hr.employees.metaSince", "since {day}", { day: formatDay(employee.hireDate, locale) }),
      ]}
    />
  );
}

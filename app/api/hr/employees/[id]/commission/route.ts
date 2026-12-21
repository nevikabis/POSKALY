import { eq } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { monthDays, resolveTimeZone } from "@/lib/dates/business-time";
import { commissionFor } from "@/lib/hr/commission";
import { businessToday, commissionHistory } from "@/lib/hr/commission-rates";
import { listCommissionRules } from "@/lib/hr/commission-rule-store";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, userExtraRoles, users } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

type Params = { id: string };

/**
 * GET /api/hr/employees/:id/commission — the employee's Commission card
 * (docs/HRM_PLAN.md §4.9): their own rate and its history, the rules that
 * can apply to them, and this month's commission so far. Pay data, so
 * `hr.view_pay`. Commission is earned by a login named salesperson on a sale:
 * an employee without a login has none. A manager tied to branches sees only
 * the employees working at one of theirs.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view_pay" }, async ({ session, params }) => {
  await assertHrOn();
  if (!isValidId(params.id)) throw new NotFoundError("Employee");
  const id = params.id.toLowerCase();
  const [employee] = await getDb()
    .select({ id: employees._id, userId: employees.userId, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees._id, id))
    .limit(1);
  if (!employee) throw new NotFoundError("Employee");
  const scope = scopeOf(session.user);
  if (scope.locationIds !== null) {
    const others = await getDb().select({ locationId: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, id));
    const branches = [employee.homeLocationId, ...others.map((row) => row.locationId)];
    if (!branches.some((branch) => scope.locationIds!.includes(branch))) throw new NotFoundError("Employee");
  }
  if (!employee.userId) return successResponse({ hasLogin: false });

  const userId = employee.userId;
  const settings = await getSettingsLean();
  const [today, history, rules, login, extras] = await Promise.all([
    businessToday(),
    commissionHistory(userId),
    listCommissionRules(),
    getDb().select({ rate: users.commissionRate, roleId: users.roleId }).from(users).where(eq(users.id, userId)).limit(1),
    getDb().select({ roleId: userExtraRoles.roleId }).from(userExtraRoles).where(eq(userExtraRoles.userId, userId)),
  ]);
  const roleIds = new Set([login[0]?.roleId, ...extras.map((row) => row.roleId)].filter(Boolean));
  const theirs = rules.filter(
    (rule) => rule.appliesTo === "everyone" || (rule.appliesTo === "role" && rule.roleId && roleIds.has(rule.roleId)) || rule.userId === userId,
  );
  const { first } = monthDays(today.slice(0, 7));
  const month = (
    await commissionFor({
      userIds: [userId],
      period: { from: first, to: today },
      timezone: resolveTimeZone(settings.general?.timezone),
      currency: settings.general?.defaultCurrency ?? "USD",
      viewer: { scope },
    })
  ).get(userId);
  return successResponse({
    hasLogin: true,
    userId,
    rate: login[0]?.rate === null || login[0]?.rate === undefined ? null : Number(login[0].rate),
    history,
    today,
    rules: theirs,
    month: {
      from: first,
      to: today,
      salesNet: month?.salesNet ?? 0,
      returnsNet: month?.returnsNet ?? 0,
      commission: month?.commission ?? 0,
      bonus: month?.bonus ?? 0,
      total: month?.total ?? 0,
    },
  });
});

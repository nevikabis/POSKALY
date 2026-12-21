import type { Executor } from "@/lib/pg/transaction";
import { audit } from "@/lib/audit";
import type { AuditAction, AuditResource } from "@/config/audit.config";
import type { AppointmentActor } from "./appointment-actor";

/**
 * CG3 W3-T3: every write of appointments leaves one Activity-log row under the one resource `appointment` (the W2-J join
 * adds it to AUDIT_RESOURCES and its label: join note W3-T3, "Audit"). `area` says which part: `appointment`,
 * `service`, `resource`, `staff`, `request`, `waitlist`. Facts only: ids, times, statuses; never a phone, a note or an address.
 */

const RESOURCE = "appointment" as AuditResource;

export async function auditAppointment(
  actor: Pick<AppointmentActor, "audit">,
  action: AuditAction,
  input: { area: "appointment" | "service" | "resource" | "staff" | "request" | "waitlist"; id: string; name?: string | null; changes?: NonNullable<Parameters<typeof audit>[1]["changes"]>; metadata?: Record<string, unknown> },
  tx?: Executor,
): Promise<void> {
  await audit(
    actor.audit,
    {
      action,
      resource: RESOURCE,
      resourceId: input.id,
      ...(input.name ? { resourceName: input.name } : {}),
      ...(input.changes ? { changes: input.changes } : {}),
      metadata: { area: input.area, ...(input.metadata ?? {}) },
    },
  );
}

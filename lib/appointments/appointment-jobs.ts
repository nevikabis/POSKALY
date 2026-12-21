import { registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { APPOINTMENT_MESSAGE, APPOINTMENT_SWEEP } from "./appointment-job-names";
import { sendAppointmentMessage, sendWaitlistOffer } from "./appointment-messages";
import { runAppointmentSweep } from "./appointment-sweep";

/**
 * CG3 W3-T3: the worker's side of appointments, registered by `registerCoreJobs` (join note W3-T3, "Jobs").
 *
 *   appointments.message   one message to a customer (queued in the write's transaction)
 *   appointments.sweep     every five minutes, every business that runs: reminders, unpaid deposits, expiries, refunds
 */
export function registerAppointmentJobs(): void {
  registerJobHandler(APPOINTMENT_MESSAGE, APPOINTMENT_MESSAGE.schema, async (payload) => {
    if (payload.kind === "waitlist_offer") {
      if (payload.waitlistId) await sendWaitlistOffer({ waitlistId: payload.waitlistId, extra: payload.extra ?? {} });
      return;
    }
    if (payload.appointmentId) await sendAppointmentMessage({ appointmentId: payload.appointmentId, kind: payload.kind, ...(payload.extra ? { extra: payload.extra } : {}) });
  });
  registerJobHandler(APPOINTMENT_SWEEP, APPOINTMENT_SWEEP.schema, async ({ at }) => {
    await runAppointmentSweep(new Date(at));
  });
  registerTenantFanOut({ key: "appointments-sweep", job: APPOINTMENT_SWEEP, cron: "*/5 * * * *" });
}

// BT port: registered once per process, where the routes and the cron route load this module.
registerAppointmentJobs();

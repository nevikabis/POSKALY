import { escapeHtml } from "@/lib/email/escape-html";
import type { PrescriptionSheet, Visit } from "./clinic-client";

/** The words of the printed prescription, already in the viewer's language (the page hands them). */
export interface PrescriptionWords {
  clinic: string;
  title: string;
  /** The visit's day, as the page writes days. */
  day: string;
  patient: string;
  doctor: string;
  signature: string;
  /** One medicine's dose, frequency, days and instructions, in words. */
  line: (index: number) => string;
  /** CLN-C (D-943): the patient's "34 y · Male · B+" ("" when not told). */
  patientSummary?: string;
  phone?: string;
  /** "BMDC reg. no.": the registration's label. */
  registration?: string;
  allergies?: string;
  diagnosis?: string;
  tests?: string;
  advice?: string;
  followUp?: string;
  /** The follow-up day, as the page writes days ("" for none). */
  followUpDay?: string;
}

/**
 * POS-107 3.20: the patient's copy of a visit's prescription, as a page for the print frame (A5). Every value is escaped.
 *
 * CLN-C (D-943): a Bangladeshi prescription pad's parts: the clinic's name with the branch's address and phone; the doctor's
 * name, degrees, specialty and BMDC registration (their doctor profile); the patient's name, age, sex and the day; the
 * allergies (so the pharmacist sees them); the diagnosis; the medicines (Rx); the tests ordered; the advice (the plan); the
 * follow-up day; the signature line. The diagnosis prints: the copy is the patient's own record, the pharmacist and the next
 * doctor read it, and every prescription pad here carries it. The doctor's note never prints (their working notes), nor the
 * referral (a letter of its own).
 */
export function prescriptionHtml(
  visit: Pick<Visit, "customerName" | "doctorName" | "prescription"> & Partial<Pick<Visit, "diagnosis" | "plan" | "followUpOn">>,
  words: PrescriptionWords,
  sheet: PrescriptionSheet | null = null,
): string {
  const e = escapeHtml;
  const rows = visit.prescription.map((line, index) => `<li><b>${e(line.medicine)}</b><br>${e(words.line(index))}</li>`).join("");
  const branch = sheet?.branch ?? null;
  const contact = [branch?.address ?? null, branch?.phone ? `${words.phone ?? "Phone"}: ${branch.phone}` : null].filter(Boolean).map((text) => `<p class="small">${e(String(text))}</p>`).join("");
  const doctor = sheet?.doctor ?? null;
  const doctorName = doctor?.name ?? visit.doctorName;
  const doctorBlock = doctorName
    ? `<div class="doctor"><p><b>${e(doctorName)}</b></p>${doctor?.degrees ? `<p class="small">${e(doctor.degrees)}</p>` : ""}${doctor?.specialty ? `<p class="small">${e(doctor.specialty)}</p>` : ""}${doctor?.registrationNo ? `<p class="small">${e(words.registration ?? "BMDC reg. no.")} ${e(doctor.registrationNo)}</p>` : ""}</div>`
    : "";
  const allergies = sheet?.patient.allergies ?? null;
  const diagnosis = visit.diagnosis?.trim() || null;
  const plan = visit.plan?.trim() || null;
  const tests = sheet?.tests ?? [];
  const section = (title: string | undefined, body: string) => `<h3>${e(title ?? "")}</h3>${body}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(words.title)}</title><style>
@page{size:A5;margin:12mm}body{font:11.5pt/1.45 system-ui,sans-serif;color:black;margin:0}.top{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.clinic{font-size:15pt;font-weight:700}.small{font-size:9.5pt}
.doctor{text-align:end}h2{font-size:12pt;margin:14px 0 6px}h3{font-size:10.5pt;margin:12px 0 4px;text-transform:uppercase;letter-spacing:.04em}
p{margin:1px 0}ol,ul{margin:0;padding-inline-start:20px}li{margin:0 0 8px;break-inside:avoid}.who{border-block:1px solid black;padding:6px 0;margin-top:8px;display:flex;flex-wrap:wrap;gap:4px 18px}
.alert{border:1.5px solid black;padding:4px 8px;margin-top:8px;font-weight:600}.sign{margin-top:44px;border-top:1px solid black;width:60%;padding-top:4px;margin-inline-start:auto;text-align:center}
</style></head><body><div class="top"><div><p class="clinic">${e(words.clinic)}</p>${branch?.name && branch.name !== words.clinic ? `<p class="small">${e(branch.name)}</p>` : ""}${contact}</div>${doctorBlock}</div>`
    + `<div class="who"><p>${e(words.patient)}: <b>${e(visit.customerName)}</b></p>${words.patientSummary ? `<p>${e(words.patientSummary)}</p>` : ""}<p>${e(words.day)}</p>${!doctorBlock && visit.doctorName ? `<p>${e(words.doctor)}: ${e(visit.doctorName)}</p>` : ""}</div>`
    + (allergies ? `<p class="alert">${e(words.allergies ?? "Allergies")}: ${e(allergies)}</p>` : "")
    + (diagnosis ? section(words.diagnosis, `<p>${e(diagnosis)}</p>`) : "")
    + `<h2>${e(words.title)}</h2><ol>${rows}</ol>`
    + (tests.length ? section(words.tests, `<ul>${tests.map((test) => `<li>${e(test)}</li>`).join("")}</ul>`) : "")
    + (plan ? section(words.advice, `<p style="white-space:pre-wrap">${e(plan)}</p>`) : "")
    + (words.followUpDay ? section(words.followUp, `<p>${e(words.followUpDay)}</p>`) : "")
    + `<p class="sign">${e(words.signature)}</p></body></html>`;
}

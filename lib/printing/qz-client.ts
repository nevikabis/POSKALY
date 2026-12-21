"use client";

import type * as QzTray from "qz-tray";

let qzPromise: Promise<typeof QzTray> | null = null;
let securityConfigured = false;

export const THERMAL_PRINTER_PROFILE_KEY =
  "posify:thermal-printer-profile:v1";

async function getQz() {
  if (!qzPromise) {
    qzPromise = import("qz-tray") as Promise<typeof QzTray>;
  }
  return qzPromise;
}

async function configureSecurity(qz: typeof QzTray) {
  if (securityConfigured) return;

  qz.security.setCertificatePromise((resolve, reject) => {
    fetch("/api/printing/qz/certificate", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());
        resolve(await response.text());
      })
      .catch((error) => reject(String(error)));
  });
  qz.security.setSignatureAlgorithm("SHA512");
  qz.security.setSignaturePromise(async (toSign) => {
    const response = await fetch("/api/printing/qz/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: toSign }),
    });
    if (!response.ok) throw new Error(await response.text());
    const payload = (await response.json()) as { signature?: string };
    if (!payload.signature) throw new Error("QZ signing response was empty");
    return payload.signature;
  });
  securityConfigured = true;
}

async function connectQzTray() {
  const qz = await getQz();
  await configureSecurity(qz);
  if (!qz.websocket.isActive()) {
    await qz.websocket.connect({ retries: 2, delay: 1 });
  }
  return qz;
}

export async function findQzPrinters(): Promise<string[]> {
  const qz = await connectQzTray();
  const result = await qz.printers.find();
  return Array.isArray(result) ? result : result ? [result] : [];
}

export async function printRawWithQz(
  printerName: string,
  jobs: string[],
  options: { jobName?: string; encoding?: string } = {},
) {
  if (!printerName.trim()) throw new Error("Select a printer first");
  if (jobs.length === 0) throw new Error("Nothing to print");

  const qz = await connectQzTray();
  const config = qz.configs.create(printerName, {
    jobName: options.jobName || "Thermal labels",
    encoding: options.encoding || "UTF-8",
    forceRaw: true,
  });
  await qz.print(
    config,
    jobs.map((data) => ({
      type: "raw" as const,
      format: "command" as const,
      flavor: "plain" as const,
      data,
    })),
  );
}

/**
 * T1: a receipt as HTML on a thermal printer through QZ Tray (its pixel/html
 * job). `widthMm` is the paper's printable width (Settings → Receipt: 58 or 80).
 */
export async function printHtmlWithQz(
  printerName: string,
  html: string,
  options: { jobName?: string; widthMm?: number } = {},
) {
  if (!printerName.trim()) throw new Error("Select a printer first");
  const qz = await connectQzTray();
  const config = qz.configs.create(printerName, {
    jobName: options.jobName || "Receipt",
    units: "mm",
    size: { width: options.widthMm ?? 80 },
    margins: 0,
    scaleContent: true,
  });
  await qz.print(config, [{ type: "pixel", format: "html", flavor: "plain", data: html }]);
}

import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { NOTE_BODY_MAX } from "@/lib/parties/contact";
import { executorOf, type InTx } from "@/lib/parties/party-store";
import { checkNoteFields } from "@/lib/parties/party-validation";
import { getDb } from "@/lib/pg/client";
import { customerNotes, supplierNotes } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Signed notes about a customer or a supplier: the one writer (an insert)
 * and the one reader. There is no edit and no delete here or anywhere: the
 * database refuses both (the append-only trigger on `customer_notes` and
 * `supplier_notes`, lib/pg/migrations).
 */

export interface PartyNoteRow {
  id: string;
  body: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export interface NoteAuthor {
  id: string;
  name: string;
}

/** Whose notes: a customer's (`customer_notes`) or a supplier's (`supplier_notes`). */
export type NoteParty = "customer" | "supplier";

type NoteRecord = { _id: string; body: string; authorId: string; authorName: string; createdAt: Date };

function toRow(note: NoteRecord): PartyNoteRow {
  return {
    id: note._id,
    body: note.body,
    authorId: note.authorId,
    authorName: note.authorName,
    createdAt: new Date(note.createdAt).toISOString(),
  };
}

const NOTE_KEY = { customer: "customer_notes_author_id_client_key_key", supplier: "supplier_notes_author_id_client_key_key" } as const;

async function noteByClientKey(executor: Executor, party: NoteParty, authorId: string, clientKey: string): Promise<NoteRecord | null> {
  const table = party === "customer" ? customerNotes : supplierNotes;
  const [note] = await executor
    .select({ _id: table._id, body: table.body, authorId: table.authorId, authorName: table.authorName, createdAt: table.createdAt })
    .from(table)
    .where(and(eq(table.authorId, authorId), eq(table.clientKey, clientKey)))
    .limit(1);
  return note ?? null;
}

/**
 * Adds a note signed by `author`. With a `clientKey` (the request's
 * Idempotency-Key) a retry, or two taps that race, write one note: the second
 * gets the first one back.
 *
 * With a `tx` the note is written in the caller's transaction (a first note
 * made with its record: both or neither). A duplicate key there has already
 * aborted the transaction, so it is thrown rather than looked up.
 */
export async function addPartyNote(params: {
  party: NoteParty;
  partyId: string;
  /** Answers whether the record exists; the caller's own read, in `tx` when given. */
  exists: (executor: Executor) => Promise<boolean>;
  body: string;
  author: NoteAuthor;
  clientKey?: string | null;
  noun: string;
} & InTx): Promise<PartyNoteRow> {
  const body = String(params.body ?? "").trim();
  if (!body) throw new ValidationError("A note cannot be empty");
  if (body.length > NOTE_BODY_MAX) throw new ValidationError(`A note is at most ${NOTE_BODY_MAX} characters`);
  const executor = executorOf(params);
  if (!isValidId(params.partyId) || !(await params.exists(executor))) {
    throw new NotFoundError(params.noun);
  }
  const partyId = params.partyId.toLowerCase();
  const authorId = params.author.id;
  const clientKey = params.clientKey?.trim() || undefined;
  const fields: Record<string, unknown> = {
    body,
    authorId,
    authorName: params.author.name.trim().slice(0, 120) || "—",
    ...(clientKey ? { clientKey } : {}),
  };
  checkNoteFields(fields);
  const values = {
    body: fields.body as string,
    authorId,
    authorName: fields.authorName as string,
    clientKey: (fields.clientKey as string | undefined) ?? null,
    createdAt: new Date(),
  };
  try {
    const [note] =
      params.party === "customer"
        ? await executor
            .insert(customerNotes)
            .values({ ...values, customerId: partyId })
            .returning({
              _id: customerNotes._id,
              body: customerNotes.body,
              authorId: customerNotes.authorId,
              authorName: customerNotes.authorName,
              createdAt: customerNotes.createdAt,
            })
        : await executor
            .insert(supplierNotes)
            .values({ ...values, supplierId: partyId })
            .returning({
              _id: supplierNotes._id,
              body: supplierNotes.body,
              authorId: supplierNotes.authorId,
              authorName: supplierNotes.authorName,
              createdAt: supplierNotes.createdAt,
            });
    return toRow(note!);
  } catch (error) {
    if (values.clientKey && !params.tx && isUniqueViolation(error, NOTE_KEY[params.party])) {
      const first = await noteByClientKey(getDb(), params.party, authorId, values.clientKey);
      if (first) return toRow(first);
    }
    throw error;
  }
}

/** A record's notes, newest first. */
export async function listPartyNotes(params: { party: NoteParty; partyId: string; limit?: number }): Promise<PartyNoteRow[]> {
  if (!isValidId(params.partyId)) return [];
  const limit = Math.min(500, Math.max(1, params.limit ?? 200));
  const partyId = params.partyId.toLowerCase();
  const table = params.party === "customer" ? customerNotes : supplierNotes;
  const owner = params.party === "customer" ? customerNotes.customerId : supplierNotes.supplierId;
  const notes = await getDb()
    .select({ _id: table._id, body: table.body, authorId: table.authorId, authorName: table.authorName, createdAt: table.createdAt })
    .from(table)
    .where(eq(owner, partyId))
    .orderBy(desc(table.createdAt), desc(table._id))
    .limit(limit);
  return notes.map(toRow);
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Clock } from "@/components/icons/i/clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Search } from "@/components/icons/i/search";
import { UserMinus } from "@/components/icons/i/user-minus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Input } from "@/components/ui/input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useCurrency } from "@/providers/currency-provider";
import { ContractForm } from "./contract-form";
import { changedSinceRead, ContractStatusBadge, decimal, formatDay, type ContractStatus, type CustomerContract } from "./contract-ui";

type Move = "active" | "expired" | "archived";

/** A customer the picker found (`till.customers.search`, the back office's customer search). */
interface FoundCustomer {
  id: string;
  name: string;
  phone: string;
}

/**
 * One contract (CG-43, D-496): its lines and the customers it prices. A holder of `customers.contracts` edits its lines
 * (a draft or an active one), makes it active (a draft or an expired one), expires it, archives it (for good), and puts
 * customers on it or takes them off; every write names the version read.
 */
export function ContractDetail({ contract: initial, canWrite }: { contract: CustomerContract; canWrite: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const { confirm } = useConfirmation();
  const [contract, setContract] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => setContract(initial), [initial]);

  const status: ContractStatus = contract.status;
  const day = (value: string | null) => (value ? formatDay(value, locale) : "—");

  /** One write: the answer replaces the contract; a version read too long ago reads it again. */
  const write = async (key: string, call: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(key);
    try {
      const saved = (await call()) as CustomerContract;
      setContract(saved);
      toast.success(done);
      router.refresh();
    } catch (error) {
      if (changedSinceRead(error)) {
        toast.error(tSafe("customers.contracts.changed", "This contract changed since you read it: it was read again"));
        router.refresh();
      } else {
        toast.error(describeApiError(error, failed));
      }
    } finally {
      setBusy(null);
    }
  };

  const move = async (to: Move) => {
    if (to === "archived") {
      const confirmed = await confirm({
        title: tSafe("customers.contracts.archiveTitle", "Archive {name}?", { name: contract.name }),
        description: tSafe("customers.contracts.archiveHelp", "It stops pricing its customers' sales and leaves the lists for good. It is kept, never deleted."),
        confirmText: tSafe("customers.contracts.archive", "Archive"),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
    }
    const done = {
      active: tSafe("customers.contracts.activated", "{name} is active: it prices its customers' sales", { name: contract.name }),
      expired: tSafe("customers.contracts.expired", "{name} expired", { name: contract.name }),
      archived: tSafe("customers.contracts.archived", "{name} was archived", { name: contract.name }),
    }[to];
    await write(
      to,
      () => native(api.POST("/api/v1/customer-contracts/{id}/status", { params: { path: { id: contract.id } }, body: { status: to, version: contract.version } })),
      done,
      tSafe("customers.contracts.statusFailed", "The contract was not changed"),
    );
  };

  const assign = (customer: FoundCustomer) =>
    write(
      `assign:${customer.id}`,
      () => native(api.POST("/api/v1/customer-contracts/{id}/customers", { params: { path: { id: contract.id } }, body: { customerIds: [customer.id], version: contract.version } })),
      tSafe("customers.contracts.assigned", "{name} is on the contract", { name: customer.name }),
      tSafe("customers.contracts.assignFailed", "The customer was not put on the contract"),
    );

  const remove = (customerId: string, name: string) =>
    write(
      `remove:${customerId}`,
      () => native(api.POST("/api/v1/customer-contracts/{id}/customers/{customerId}/remove", { params: { path: { id: contract.id, customerId } }, body: { version: contract.version } })),
      tSafe("customers.contracts.removed", "{name} was taken off the contract", { name }),
      tSafe("customers.contracts.removeFailed", "The customer was not taken off"),
    );

  if (editing) {
    return (
      <ContractForm
        contract={contract}
        onCancel={() => setEditing(false)}
        onSaved={(saved) => {
          setContract(saved);
          setEditing(false);
        }}
      />
    );
  }

  const editable = canWrite && (status === "draft" || status === "active");
  return (
    <div className="space-y-4" data-testid="contract-detail">
      <PageHeader
        title={contract.name}
        status={<ContractStatusBadge status={status} />}
        description={contract.notes ?? undefined}
        secondary={[
          canWrite && editable ? (
            <Button key="edit" type="button" variant="secondary" onClick={() => setEditing(true)} disabled={busy !== null} data-testid="contract-edit">
              <Pencil className="me-1.5 h-4 w-4" />
              {tSafe("customers.contracts.editLines", "Edit lines")}
            </Button>
          ) : undefined,
          canWrite && status === "active" ? (
            <Button key="expire" type="button" variant="secondary" onClick={() => void move("expired")} disabled={busy !== null} data-testid="contract-expire">
              <Clock className="me-1.5 h-4 w-4" />
              {tSafe("customers.contracts.expire", "Expire")}
            </Button>
          ) : undefined,
        ]}
        more={
          canWrite
            ? [
                ...(status !== "archived" ? [{ key: "archive", label: tSafe("customers.contracts.archive", "Archive"), icon: <Archive />, disabled: busy !== null, onSelect: () => void move("archived") }] : []),
              ]
            : undefined
        }
        primary={
          canWrite && (status === "draft" || status === "expired") ? (
            <Button type="button" onClick={() => void move("active")} disabled={busy !== null} data-testid="contract-activate">
              {busy === "active" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="me-1.5 h-4 w-4" />}
              {tSafe("customers.contracts.activate", "Make active")}
            </Button>
          ) : undefined
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("customers.contracts.lines", "Lines")}</CardTitle>
          <CardDescription>
            {status === "active"
              ? tSafe("customers.contracts.activeHelp", "These prices win over the group's and the branch's for the customers below, on the days each line names.")
              : tSafe("customers.contracts.inactiveHelp", "It prices nothing until it is active.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {contract.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tSafe("customers.contracts.noLines", "No lines yet")}</p>
          ) : (
            <TableFrame tableClassName="min-w-[720px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("customers.contracts.form.item", "Item")}</TableHead>
                  <TableHead>{tSafe("customers.contracts.form.pack", "Unit")}</TableHead>
                  <TableHead className="text-end">{tSafe("customers.contracts.columns.price", "Price")}</TableHead>
                  <TableHead className="text-end">{tSafe("customers.contracts.columns.minQty", "From")}</TableHead>
                  <TableHead>{tSafe("customers.contracts.columns.valid", "Valid")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {contract.lines.map((line) => (
                  <TableRow key={line.id} data-testid={`contract-line-row-${line.id}`}>
                    <TableCell className="text-sm">
                      {line.productName}
                      {line.variantName ? <span className="text-muted-foreground"> · {line.variantName}</span> : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {line.pack
                        ? tSafe("customers.contracts.form.packOption", "{name} ({factor})", { name: line.pack.name, factor: decimal(line.pack.factor) ?? 0 })
                        : line.packUnitId
                          ? tSafe("customers.contracts.packGone", "A pack no longer sold")
                          : tSafe("customers.contracts.form.ownUnit", "Its own unit")}
                    </TableCell>
                    <TableCell className="text-end text-sm tabular-nums">
                      {line.price !== null ? formatPrice(decimal(line.price) ?? 0) : tSafe("customers.contracts.percentOffValue", "{percent}% off", { percent: decimal(line.percentOff) ?? 0 })}
                    </TableCell>
                    <TableCell className="text-end text-sm tabular-nums">{line.minQty !== null ? decimal(line.minQty) : "—"}</TableCell>
                    <TableCell className="text-sm">{line.validTo ? `${day(line.validFrom)} – ${day(line.validTo)}` : tSafe("customers.contracts.fromOnly", "from {day}", { day: day(line.validFrom) })}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("customers.contracts.customers", "Customers")}</CardTitle>
          <CardDescription>{tSafe("customers.contracts.customersHelp", "The customers whose sales it prices. Many may share one contract, such as a chain's branches.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {canWrite && status !== "archived" ? <CustomerAdder onPick={(customer) => void assign(customer)} disabled={busy !== null} taken={contract.customers.map((entry) => entry.customerId)} /> : null}
          {contract.customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tSafe("customers.contracts.noCustomers", "No customers on it yet")}</p>
          ) : (
            <ul className="divide-y divide-border border-y border-border" data-testid="contract-customers">
              {contract.customers.map((customer) => (
                <li key={customer.customerId} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <Link href={`/customers/${customer.customerId}`} className="font-medium underline-offset-4 hover:underline">
                      {customer.name}
                    </Link>
                    {customer.phone ? <span className="ms-2 text-xs text-muted-foreground">{customer.phone}</span> : null}
                  </div>
                  {canWrite && status !== "archived" ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => void remove(customer.customerId, customer.name)} disabled={busy !== null} aria-label={tSafe("customers.contracts.removeCustomer", "Take {name} off", { name: customer.name })}>
                      <UserMinus className="me-1.5 h-4 w-4" />
                      {tSafe("customers.contracts.remove", "Take off")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Finds a customer by name, phone or email (two characters at least) to put on the contract. */
function CustomerAdder({ onPick, disabled, taken }: { onPick: (customer: FoundCustomer) => void; disabled: boolean; taken: readonly string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [text, setText] = useState("");
  const [results, setResults] = useState<FoundCustomer[]>([]);
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const term = text.trim();

  useEffect(() => {
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const current = (requestId.current += 1);
    const timer = setTimeout(() => {
      setLoading(true);
      native(api.GET("/api/v1/customers/search", { params: { query: { q: term, limit: 8 } } }))
        .then((data: { customers: Array<{ id: string; name: string; phone: string | null }> }) => {
          if (requestId.current === current) setResults(data.customers.map((row) => ({ id: row.id, name: row.name, phone: row.phone ?? "" })));
        })
        .catch(() => {
          if (requestId.current === current) setResults([]);
        })
        .finally(() => {
          if (requestId.current === current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [term]);

  return (
    <div className="space-y-2" data-testid="contract-customer-adder">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={text}
          disabled={disabled}
          className="ps-9"
          onChange={(event) => setText(event.target.value)}
          placeholder={tSafe("customers.contracts.findCustomer", "Put a customer on it: search by name, phone or email")}
          aria-label={tSafe("customers.contracts.findCustomer", "Put a customer on it: search by name, phone or email")}
        />
      </div>
      {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      {results.length > 0 ? (
        <ul className="divide-y divide-border border-y border-border">
          {results.map((customer) => (
            <li key={customer.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 truncate">
                {customer.name}
                {customer.phone ? <span className="ms-2 text-xs text-muted-foreground">{customer.phone}</span> : null}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled || taken.includes(customer.id)}
                onClick={() => {
                  onPick(customer);
                  setText("");
                  setResults([]);
                }}
              >
                {taken.includes(customer.id) ? tSafe("customers.contracts.onIt", "On it") : tSafe("customers.contracts.add", "Put on")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

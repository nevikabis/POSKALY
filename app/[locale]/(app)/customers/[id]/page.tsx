import { requirePermission } from "@/lib/access/page-guard";
import { CustomerDetailView } from "@/components/customers/customer-detail";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { hasPermission } from "@/lib/access/permissions";
import { hasFeature } from "@/lib/business-type";
import { TradeTypeCard } from "@/components/customers/trade-type-card/trade-type-card";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One customer: who they are, what they owe and hold, and their tabs. */
export default async function CustomerPage({ params }: PageProps) {
  const { locale, id } = await params;
  const session = await requirePermission(locale, "customers.view");
  // BT port wave 1: the customer's trade type, while Settings → POS "Customer trade types" is on.
  const tradeTypes = await hasFeature("tradetype");
  return (
    <>
      <CustomerDetailView customerId={id} permissions={session.user.permissions} hiddenFeatures={await hiddenNavFeatures()} />
      {tradeTypes ? (
        <div className="mt-6">
          <TradeTypeCard customerId={id} canEdit={hasPermission(session.user.permissions, "customers.edit")} />
        </div>
      ) : null}
    </>
  );
}

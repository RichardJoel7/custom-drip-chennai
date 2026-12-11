import { Badge } from "@/components/ui/badge";
import { ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, type OrderStatus, type PaymentStatus, type PaymentType } from "@/types";

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  const tone =
    status === "paid"
      ? "success"
      : status === "rejected" || status === "failed"
        ? "danger"
        : status === "refunded"
          ? "neutral"
          : "warning";
  return <Badge tone={tone}>{PAYMENT_STATUS_LABELS[status]}</Badge>;
}

/** Lime = paid and waiting to ship (outlined once packed), black = on its way, green = delivered. */
export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  switch (status) {
    case "payment_confirmed":
      return <Badge tone="accent">{ORDER_STATUS_LABELS[status]}</Badge>;
    case "packed":
      return (
        <Badge tone="accent" className="border border-foreground! py-0.5">
          {ORDER_STATUS_LABELS[status]}
        </Badge>
      );
    case "shipped":
      return <Badge className="bg-foreground text-background">{ORDER_STATUS_LABELS[status]}</Badge>;
    case "delivered":
      return <Badge tone="success">{ORDER_STATUS_LABELS[status]}</Badge>;
    case "cancelled":
      return <Badge tone="danger">{ORDER_STATUS_LABELS[status]}</Badge>;
    default:
      return <Badge tone="neutral">{ORDER_STATUS_LABELS[status]}</Badge>;
  }
}

/** Cash on Delivery stands out (outlined); prepaid, the usual case, stays quiet. */
export function PaymentTypeBadge({ type }: { type: PaymentType | undefined }) {
  return type === "cod" ? (
    <Badge className="border border-foreground! bg-background px-2 py-0.5">COD</Badge>
  ) : (
    <Badge className="px-2 py-0.5">Prepaid</Badge>
  );
}

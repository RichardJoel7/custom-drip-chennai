import { ProductCard } from "@/components/products/product-card";
import { cn } from "@/lib/utils/cn";
import type { ProductWithDetails } from "@/types";

/** `className` adjusts the columns, e.g. three beside the shop's filter sidebar. */
export function ProductGrid({ products, className }: { products: ProductWithDetails[]; className?: string }) {
  if (products.length === 0) {
    return (
      <div className="py-16 text-center text-muted-foreground">
        No products available right now. Check back soon.
      </div>
    );
  }

  return (
    <div className={cn("grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4", className)}>
      {products.map((product) => (
        <ProductCard key={product.id} product={product} />
      ))}
    </div>
  );
}

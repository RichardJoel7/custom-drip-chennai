import type { Metadata } from "next";
import { HalftoneStudio } from "@/components/admin/halftone-studio";
import { requireAdmin } from "@/lib/supabase/require-admin";

export const metadata: Metadata = { title: "Halftone Studio" };

export default async function HalftoneStudioPage() {
  await requireAdmin();

  return (
    <div>
      <h1 className="font-display text-3xl tracking-wide">HALFTONE STUDIO</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        Turn any image into realistic halftone dots: a transparent PNG for DTF, or black-and-white films for screen
        printing. It all happens in this browser; nothing is uploaded.
      </p>
      <HalftoneStudio />
    </div>
  );
}

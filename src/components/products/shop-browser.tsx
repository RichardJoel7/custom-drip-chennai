"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ProductGrid } from "@/components/products/product-grid";
import { Button, LinkButton } from "@/components/ui/button";
import {
  NO_FILTERS,
  SHOP_SORTS,
  activeFilterCount,
  applyShopFilters,
  hasChoice,
  shopFacets,
  shopQueryString,
  toggleChoice,
  type MultiFacet,
  type ShopFilters,
  type ShopSort,
} from "@/lib/products/shop-filters";
import { trackSearch } from "@/lib/analytics/track";
import { cn } from "@/lib/utils/cn";
import { getColorSwatch } from "@/lib/utils/color-swatch";
import type { ProductWithDetails } from "@/types";

type FacetId = "gender" | MultiFacet;
type Facets = ReturnType<typeof shopFacets>;

const GENDERS = [
  { value: null, label: "All" },
  { value: "men", label: "Men" },
  { value: "women", label: "Women" },
] as const;

const FACET_TITLES: Record<FacetId, string> = { gender: "Gender", collection: "Collection", colour: "Colour", size: "Size" };

/** In the sidebar, collections past this many fold behind "Show all". */
const COLLECTIONS_SHOWN = 8;

/**
 * The shop: filters in a sidebar on the left on desktop; on tablets and phones a Sort / Filter bar
 * pinned to the bottom opens them as a sheet (as the big fashion stores do). Everything happens in
 * the browser on the tees the page already has; the address bar follows along, so a filtered view
 * can be shared (e.g. /shop?collection=THALA%20T-SHIRT&size=M&size=L).
 */
export function ShopBrowser({ products, initial }: { products: ProductWithDetails[]; initial: ShopFilters }) {
  const [filters, setFilters] = useState(initial);
  const [sheet, setSheet] = useState<"filters" | "sort" | null>(null);

  const facets = useMemo(() => shopFacets(products), [products]);
  const results = useMemo(() => applyShopFilters(products, filters), [products, filters]);
  const filterCount = activeFilterCount(filters);
  const narrowed = filterCount > 0 || filters.q.trim() !== "";
  const sections = facetSections(facets);

  // Keep the address in step (without reloading), a moment after the last keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = `${window.location.pathname}${shopQueryString(filters)}`;
      if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
    }, 300);
    return () => clearTimeout(timer);
  }, [filters]);

  // What people search for (and don't find) tells you what to print next: counted once they
  // stop typing, once per word.
  const lastSearch = useRef("");
  useEffect(() => {
    const term = filters.q.trim().toLowerCase();
    if (term.length < 3 || term === lastSearch.current) return;
    const timer = setTimeout(() => {
      lastSearch.current = term;
      trackSearch(term);
    }, 1200);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const set = useCallback((patch: Partial<ShopFilters>) => setFilters((f) => ({ ...f, ...patch })), []);
  const closeSheet = useCallback(() => setSheet(null), []);
  const clearAll = () => setFilters((f) => ({ ...NO_FILTERS, q: f.q, sort: f.sort }));
  const clearEverything = () => setFilters((f) => ({ ...NO_FILTERS, sort: f.sort }));

  const heading =
    filters.collection.length === 1
      ? filters.collection[0].replace(/\s+/g, " ").toUpperCase()
      : filters.gender
        ? filters.gender === "men"
          ? "MEN'S"
          : "WOMEN'S"
        : "SHOP";

  const chips: { label: string; remove: () => void }[] = [
    ...(filters.gender ? [{ label: filters.gender === "men" ? "Men" : "Women", remove: () => set({ gender: null }) }] : []),
    ...(["collection", "colour", "size"] as const).flatMap((facet) =>
      filters[facet].map((value) => ({
        label: facet === "size" ? `Size ${value}` : value,
        remove: () => setFilters((f) => ({ ...f, [facet]: toggleChoice(f[facet], value) })),
      }))
    ),
  ];
  const sortLabel = (SHOP_SORTS.find((s) => s.value === filters.sort) ?? SHOP_SORTS[0]).label;

  return (
    <>
      <h1 className="font-display text-4xl tracking-wide sm:text-5xl">{heading}</h1>
      <p className="mt-2 text-muted-foreground" aria-live="polite">
        {narrowed ? `${results.length} of ${products.length} tees` : `${products.length} tees in stock`}
      </p>

      <div className="mt-6 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10 xl:gap-12">
        {/* DESKTOP: the filters down the left, staying in view while the tees scroll */}
        <aside className="hidden lg:block" aria-label="Filters">
          <div className="no-scrollbar sticky top-28 max-h-[calc(100dvh-8.5rem)] overflow-y-auto overscroll-contain pb-6">
            <div className="flex items-baseline justify-between border-b border-foreground! pb-3">
              <h2 className="font-display text-xl tracking-wide">FILTERS</h2>
              {filterCount > 0 && (
                <button type="button" onClick={clearAll} className="text-xs font-semibold uppercase tracking-wide underline underline-offset-4 hover:opacity-70">
                  Clear all
                </button>
              )}
            </div>
            {sections.map((facet) => (
              <SidebarGroup key={facet} title={FACET_TITLES[facet]} picked={pickedCount(filters, facet)}>
                <FacetOptions facet={facet} products={products} facets={facets} filters={filters} onChange={set} compact />
              </SidebarGroup>
            ))}
          </div>
        </aside>

        <div className="min-w-0">
          {/* search everywhere; sort sits beside it on desktop (the bottom bar has it below) */}
          <div className="flex items-center gap-3">
            <SearchBox value={filters.q} onChange={(q) => set({ q })} />
            <div className="hidden lg:block">
              <SortMenu value={filters.sort} onChange={(sort) => set({ sort })} />
            </div>
          </div>

          {chips.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {chips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={chip.remove}
                  aria-label={`Remove ${chip.label}`}
                  className="flex h-8 items-center gap-1.5 rounded-full border border-border bg-muted pl-3 pr-2 text-xs font-semibold transition-colors hover:border-foreground!"
                >
                  {chip.label}
                  <CloseIcon size={12} />
                </button>
              ))}
              <button type="button" onClick={clearAll} className="px-1 text-xs font-semibold uppercase tracking-wide underline underline-offset-4 hover:opacity-70">
                Clear all
              </button>
            </div>
          )}

          <div className="mt-5">
            {results.length > 0 || products.length === 0 ? (
              <ProductGrid products={results} className="lg:grid-cols-3" />
            ) : (
              <div className="mx-auto max-w-md py-14 text-center">
                <p className="font-display text-2xl tracking-wide">NO TEES MATCH</p>
                <p className="mt-2 text-sm text-muted-foreground">
                  {filters.q.trim() ? <>Nothing for &ldquo;{filters.q.trim()}&rdquo;{filterCount > 0 && " with these filters"}.</> : "Nothing with these filters."}{" "}
                  Try another word, or design exactly what you want.
                </p>
                <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
                  <Button variant="outline" onClick={clearEverything}>
                    Clear search &amp; filters
                  </Button>
                  <LinkButton href="/customize">Design your own →</LinkButton>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* TABLETS AND PHONES: Sort / Filter held at the bottom of the screen, in thumb's reach, while
          the tees scroll by; after the last tee it settles in place, so it never covers the footer
          and is still there when a filter leaves only a few tees */}
      <div
        data-shop-bar
        className="sticky bottom-0 z-30 -mx-4 mt-8 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.25)] backdrop-blur sm:-mx-6 lg:hidden"
      >
        <div className="mx-auto grid max-w-3xl grid-cols-2 divide-x divide-border">
          <button type="button" onClick={() => setSheet("sort")} aria-haspopup="dialog" className="flex h-14 flex-col items-center justify-center gap-0.5">
            <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em]">
              <SortIcon />
              Sort
            </span>
            <span className="text-[11px] text-muted-foreground">{sortLabel}</span>
          </button>
          <button type="button" onClick={() => setSheet("filters")} aria-haspopup="dialog" className="flex h-14 flex-col items-center justify-center gap-0.5">
            <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em]">
              <FilterIcon />
              Filter
              {filterCount > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] text-accent-foreground">{filterCount}</span>
              )}
            </span>
            <span className="text-[11px] text-muted-foreground">{filterCount > 0 ? `${results.length} tees` : "All tees"}</span>
          </button>
        </div>
      </div>

      {sheet === "filters" && (
        <FilterSheet
          sections={sections}
          products={products}
          facets={facets}
          filters={filters}
          resultCount={results.length}
          onChange={set}
          onClear={clearAll}
          onClose={closeSheet}
        />
      )}
      {sheet === "sort" && <SortSheet value={filters.sort} onChange={(sort) => set({ sort })} onClose={closeSheet} />}
    </>
  );
}

/** The filter groups this stock has something in, in order. */
function facetSections(facets: Facets): FacetId[] {
  return [
    facets.hasGender && ("gender" as const),
    facets.collections.length > 0 && ("collection" as const),
    facets.colours.length > 0 && ("colour" as const),
    facets.sizes.length > 0 && ("size" as const),
  ].filter((f): f is FacetId => !!f);
}

const pickedCount = (filters: ShopFilters, facet: FacetId) => (facet === "gender" ? (filters.gender ? 1 : 0) : filters[facet].length);

function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  return (
    <div className="relative min-w-0 flex-1">
      <SearchIcon className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search tees, collections, colours…"
        aria-label="Search tees"
        enterKeyHint="search"
        autoComplete="off"
        // 16px on phones, or iOS zooms the page in when the box is tapped
        className="h-11 w-full rounded-full border border-border bg-muted pl-11 pr-11 text-base outline-none transition-colors placeholder:text-muted-foreground focus:border-foreground! focus:bg-background sm:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-border hover:text-foreground"
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

/** One collapsible filter group in the desktop sidebar. */
function SidebarGroup({ title, picked, children }: { title: string; picked: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-b border-border py-4">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between text-left">
        <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em]">
          {title}
          {picked > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] text-accent-foreground">{picked}</span>
          )}
        </span>
        <ChevronIcon open={open} />
      </button>
      {open && <div className="mt-3">{children}</div>}
    </section>
  );
}

/**
 * The choices for one filter, each with how many tees it would show alongside the other filters.
 * `compact` is the sidebar's narrower column (long collection lists fold behind "Show all").
 */
function FacetOptions({
  facet,
  products,
  facets,
  filters,
  onChange,
  compact,
}: {
  facet: FacetId;
  products: ProductWithDetails[];
  facets: Facets;
  filters: ShopFilters;
  onChange: (patch: Partial<ShopFilters>) => void;
  compact?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const countWith = (patch: Partial<ShopFilters>) => applyShopFilters(products, { ...filters, ...patch }).length;

  if (facet === "gender") {
    return (
      <div role="radiogroup" aria-label={FACET_TITLES.gender} className="space-y-0.5">
        {GENDERS.map((g) => (
          <OptionRow
            key={g.label}
            kind="radio"
            selected={filters.gender === g.value}
            count={countWith({ gender: g.value })}
            onClick={() => onChange({ gender: g.value })}
          >
            {g.label}
          </OptionRow>
        ))}
      </div>
    );
  }

  if (facet === "size") {
    return (
      <div role="group" aria-label={FACET_TITLES.size} className="flex flex-wrap gap-2">
        {facets.sizes.map((s) => {
          const selected = hasChoice(filters.size, s);
          const count = countWith({ size: [s] });
          return (
            <button
              key={s}
              type="button"
              aria-pressed={selected}
              disabled={!selected && count === 0}
              onClick={() => onChange({ size: toggleChoice(filters.size, s) })}
              title={`${count} tee${count === 1 ? "" : "s"}`}
              className={cn(
                "flex h-10 min-w-12 items-center justify-center rounded-xl border px-3 text-sm font-semibold transition-colors disabled:opacity-30",
                selected ? "border-foreground! bg-foreground text-background" : "border-border hover:border-foreground!"
              )}
            >
              {s}
            </button>
          );
        })}
      </div>
    );
  }

  const values = facet === "collection" ? facets.collections : facets.colours;
  const folded = compact && facet === "collection" && values.length > COLLECTIONS_SHOWN && !showAll;
  // keep ticked choices visible even when the list is folded
  const shown = folded ? values.filter((v, i) => i < COLLECTIONS_SHOWN || hasChoice(filters[facet], v)) : values;
  return (
    <div role="group" aria-label={FACET_TITLES[facet]} className="space-y-0.5">
      {shown.map((value) => {
        const selected = hasChoice(filters[facet], value);
        const count = countWith({ [facet]: [value] });
        const hex = facet === "colour" ? getColorSwatch(value) : null;
        return (
          <OptionRow
            key={value}
            kind="checkbox"
            selected={selected}
            count={count}
            swatch={hex}
            onClick={() => onChange({ [facet]: toggleChoice(filters[facet], value) })}
          >
            {value}
          </OptionRow>
        );
      })}
      {compact && facet === "collection" && values.length > COLLECTIONS_SHOWN && (
        <button type="button" onClick={() => setShowAll((s) => !s)} className="mt-1 text-xs font-semibold uppercase tracking-wide underline underline-offset-4 hover:opacity-70">
          {showAll ? "Show less" : `Show all ${values.length}`}
        </button>
      )}
    </div>
  );
}

function OptionRow({
  kind,
  selected,
  count,
  swatch,
  onClick,
  children,
}: {
  kind: "checkbox" | "radio";
  selected: boolean;
  count: number;
  swatch?: string | null;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role={kind}
      aria-checked={selected}
      disabled={!selected && count === 0}
      onClick={onClick}
      className="group flex min-h-10 w-full items-center gap-3 rounded-lg py-1.5 text-left text-sm transition-opacity disabled:opacity-35"
    >
      <span
        className={cn(
          "flex h-[18px] w-[18px] flex-none items-center justify-center border transition-colors",
          kind === "radio" ? "rounded-full" : "rounded-[5px]",
          selected ? "border-foreground! bg-foreground text-background" : "border-foreground/35! group-enabled:group-hover:border-foreground!"
        )}
      >
        {selected && (kind === "radio" ? <span className="h-1.5 w-1.5 rounded-full bg-background" /> : <CheckIcon size={12} />)}
      </span>
      {swatch && <span className="h-4 w-4 flex-none rounded-full border border-black/25!" style={{ backgroundColor: swatch }} />}
      <span className={cn("min-w-0 flex-1 truncate", selected && "font-semibold")}>{children}</span>
      <span className="flex-none text-xs text-muted-foreground">{count}</span>
    </button>
  );
}

/** Locks the page behind a sheet, closes it with Esc and hands focus back after. */
function useSheet(onClose: () => void, focusRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";
    focusRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, [onClose, focusRef]);
}

/**
 * Tablets and phones: the filters full screen on a phone, a panel from the left on a tablet —
 * the groups down the left, the chosen group's choices on the right. They apply as they're tapped.
 */
function FilterSheet({
  sections,
  products,
  facets,
  filters,
  resultCount,
  onChange,
  onClear,
  onClose,
}: {
  sections: FacetId[];
  products: ProductWithDetails[];
  facets: Facets;
  filters: ShopFilters;
  resultCount: number;
  onChange: (patch: Partial<ShopFilters>) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState<FacetId>(sections[0] ?? "size");
  const filterCount = activeFilterCount(filters);
  useSheet(onClose, closeRef);

  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-labelledby="shop-filters-title">
      <button type="button" aria-label="Close filters" tabIndex={-1} className="absolute inset-0 hidden cursor-default bg-black/50 backdrop-blur-sm md:block" onClick={onClose} />

      <div className="relative flex h-full w-full flex-col bg-background md:w-[30rem] md:max-w-[90vw] md:rounded-r-3xl md:shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id="shop-filters-title" className="font-display text-2xl tracking-wide">
            FILTERS
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border hover:border-foreground!"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <div role="tablist" aria-orientation="vertical" aria-label="Filter by" className="w-36 flex-none overflow-y-auto bg-muted">
            {sections.map((facet) => {
              const picked = pickedCount(filters, facet);
              return (
                <button
                  key={facet}
                  type="button"
                  role="tab"
                  id={`shop-tab-${facet}`}
                  aria-selected={active === facet}
                  aria-controls="shop-filter-pane"
                  onClick={() => setActive(facet)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 border-l-4 px-4 py-4 text-left text-sm font-semibold transition-colors",
                    active === facet ? "border-foreground! bg-background" : "border-transparent! text-foreground/70"
                  )}
                >
                  {FACET_TITLES[facet]}
                  {picked > 0 && (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] text-accent-foreground">{picked}</span>
                  )}
                </button>
              );
            })}
          </div>
          <div id="shop-filter-pane" role="tabpanel" aria-labelledby={`shop-tab-${active}`} className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
            <FacetOptions facet={active} products={products} facets={facets} filters={filters} onChange={onChange} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-border px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
          <Button variant="outline" onClick={onClear} disabled={filterCount === 0}>
            Clear all
          </Button>
          <Button onClick={onClose}>
            Show {resultCount} tee{resultCount === 1 ? "" : "s"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Tablets and phones: the sort choices in a sheet from the bottom. */
function SortSheet({ value, onChange, onClose }: { value: ShopSort; onChange: (sort: ShopSort) => void; onClose: () => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  useSheet(onClose, listRef);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby="shop-sort-title">
      <button type="button" aria-label="Close sort" tabIndex={-1} className="absolute inset-0 cursor-default bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-t-3xl bg-background px-2 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 shadow-2xl">
        <div className="mx-auto mb-1 mt-1 h-1 w-10 rounded-full bg-border" aria-hidden="true" />
        <h2 id="shop-sort-title" className="px-4 pb-1 pt-3 text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
          Sort by
        </h2>
        <div ref={listRef} tabIndex={-1} role="radiogroup" aria-labelledby="shop-sort-title" className="outline-none">
          {SHOP_SORTS.map((s) => {
            const selected = s.value === value;
            return (
              <button
                key={s.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  onChange(s.value);
                  onClose();
                }}
                className={cn("flex w-full items-center justify-between rounded-xl px-4 py-3.5 text-left text-sm hover:bg-muted", selected && "font-bold")}
              >
                {s.label}
                <span
                  className={cn(
                    "flex h-5 w-5 items-center justify-center rounded-full border",
                    selected ? "border-foreground! bg-foreground" : "border-foreground/35!"
                  )}
                >
                  {selected && <span className="h-2 w-2 rounded-full bg-background" />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Desktop sort: a dark dropdown like the header's menus. */
function SortMenu({ value, onChange }: { value: ShopSort; onChange: (sort: ShopSort) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const current = SHOP_SORTS.find((s) => s.value === value) ?? SHOP_SORTS[0];

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        rootRef.current?.querySelector<HTMLElement>("button")?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Up/down arrows move between the choices.
  function onListKeyDown(event: React.KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const at = options.indexOf(document.activeElement as HTMLElement);
    options[(at + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length]?.focus();
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Sort tees: ${current.label}`}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex h-11 items-center gap-2 whitespace-nowrap rounded-full border bg-background px-5 text-xs font-semibold uppercase tracking-wide transition-colors",
          open ? "border-foreground!" : "border-border hover:border-foreground!"
        )}
      >
        <SortIcon />
        <span className="text-muted-foreground">Sort:</span>
        {current.label}
        <ChevronIcon open={open} />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-label="Sort tees"
          onKeyDown={onListKeyDown}
          className="glass-menu absolute right-0 top-full z-40 mt-2 w-60 overflow-hidden rounded-2xl p-1.5 text-white"
        >
          {SHOP_SORTS.map((s) => {
            const selected = s.value === value;
            return (
              <button
                key={s.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(s.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-semibold outline-none transition-colors hover:bg-white/10 focus-visible:bg-white/15",
                  selected ? "text-accent" : "text-white/90"
                )}
              >
                {s.label}
                {selected && <CheckIcon />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
      <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function FilterIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function SortIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="flex-none">
      <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn("flex-none transition-transform", open && "rotate-180")}>
      <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="flex-none">
      <path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

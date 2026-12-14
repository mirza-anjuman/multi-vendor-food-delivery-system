import React, { useEffect, useMemo, useState } from "react";
import { Plus, Search, ShieldAlert, UtensilsCrossed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { FoodImage } from "@/components/ui/FoodImage";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import menuService from "@/services/menuService";
import type { MenuCategory, MenuItem } from "@/types/menu";
import type { AddGroupItemPayload } from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

export interface GroupMenuBrowserProps {
  restaurantId: string;
  disabled?: boolean;
  perPersonCap?: number;
  mySubtotal: number;
  capRemaining?: number;
  addingItemId?: string | null;
  onAddItem: (payload: AddGroupItemPayload) => Promise<boolean>;
}

export const GroupMenuBrowser: React.FC<GroupMenuBrowserProps> = ({
  restaurantId,
  disabled = false,
  perPersonCap,
  mySubtotal,
  capRemaining,
  addingItemId,
  onAddItem,
}) => {
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("all");

  // Customization modal state
  const [customItem, setCustomItem] = useState<MenuItem | null>(null);
  const [qty, setQty] = useState(1);
  const [selectedVariantId, setSelectedVariantId] = useState<string>("");
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [submittingCustom, setSubmittingCustom] = useState(false);

  const loadMenu = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await menuService.getMenu(restaurantId);
    if (res.success && res.data) {
      setCategories(res.data.categories.filter((c) => c.isActive));
      setItems(
        res.data.items.filter(
          (i) => i.isAvailable && i.stockStatus === "available",
        ),
      );
    } else {
      setError(res.message || "Failed to load restaurant menu.");
    }
    setLoading(false);
  }, [restaurantId]);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (activeCategory !== "all" && item.categoryId !== activeCategory) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [items, search, activeCategory]);

  const openCustomize = (item: MenuItem) => {
    setCustomItem(item);
    setQty(1);
    setSelectedVariantId(item.variants?.[0]?._id ?? "");
    setSelectedAddonIds([]);
    setNotes("");
  };

  const handleQuickOrCustomAdd = async (item: MenuItem) => {
    if (disabled) return;
    const hasOptions =
      (item.variants && item.variants.length > 0) ||
      (item.addons && item.addons.length > 0);
    if (hasOptions) {
      openCustomize(item);
      return;
    }
    await onAddItem({ menuItemId: item._id, quantity: 1 });
  };

  const handleConfirmCustomAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customItem) return;
    setSubmittingCustom(true);
    try {
      const variants = selectedVariantId
        ? [{ optionId: selectedVariantId }]
        : [];
      const addons = selectedAddonIds.map((id) => ({ optionId: id }));
      const ok = await onAddItem({
        menuItemId: customItem._id,
        quantity: qty,
        variants,
        addons,
        specialInstructions: notes.trim() || undefined,
      });
      if (ok) {
        setCustomItem(null);
      }
    } finally {
      setSubmittingCustom(false);
    }
  };

  const capProgressPct =
    perPersonCap && perPersonCap > 0
      ? Math.min(100, Math.round((mySubtotal / perPersonCap) * 100))
      : 0;

  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UtensilsCrossed className="h-4 w-4 text-orange-600" aria-hidden="true" />
          <h2 className="text-base font-bold text-foreground">Add Items from Menu</h2>
        </div>
        {perPersonCap !== undefined && (
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              Your cap:{" "}
              <span className="font-bold text-foreground tabular-nums">
                {formatCurrency(mySubtotal)} / {formatCurrency(perPersonCap)}
              </span>
            </span>
            {capRemaining !== undefined && (
              <span
                className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${
                  capRemaining <= 0
                    ? "bg-red-50 text-red-700"
                    : "bg-orange-50 text-orange-700"
                }`}
              >
                {formatCurrency(capRemaining)} left
              </span>
            )}
          </div>
        )}
      </div>

      {/* Per-person cap progress bar */}
      {perPersonCap !== undefined && (
        <div className="space-y-1">
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={capProgressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Per-person spending cap usage"
          >
            <div
              className={`h-full transition-all ${
                capProgressPct >= 95
                  ? "bg-red-500"
                  : capProgressPct >= 75
                    ? "bg-amber-500"
                    : "bg-orange-500"
              }`}
              style={{ width: `${capProgressPct}%` }}
            />
          </div>
          {capRemaining !== undefined && capRemaining <= 0 && (
            <p className="flex items-center gap-1 text-xs font-medium text-red-600">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              You have reached your per-person item limit. Remove an item to add another.
            </p>
          )}
        </div>
      )}

      {/* Search & Category pills */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search menu items…"
            className="pl-9"
            aria-label="Search menu items"
          />
        </div>

        {categories.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <Button
              type="button"
              size="sm"
              variant={activeCategory === "all" ? "brand" : "outline"}
              className="shrink-0"
              onClick={() => setActiveCategory("all")}
            >
              All ({items.length})
            </Button>
            {categories.map((cat) => (
              <Button
                key={cat._id}
                type="button"
                size="sm"
                variant={activeCategory === cat._id ? "brand" : "outline"}
                className="shrink-0"
                onClick={() => setActiveCategory(cat._id)}
              >
                {cat.name}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* Menu items grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="status" aria-label="Loading menu">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex gap-3 rounded-xl border border-border p-3">
              <Skeleton className="h-20 w-24 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-8 w-24" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <ErrorState
          title="Could not load menu"
          description={error}
          onRetry={loadMenu}
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={UtensilsCrossed}
          title="No matching dishes"
          description="Try clearing your search or selecting another category."
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {filteredItems.map((item) => {
            const hasOptions =
              (item.variants && item.variants.length > 0) ||
              (item.addons && item.addons.length > 0);
            const isAdding = addingItemId === item._id;

            return (
              <div
                key={item._id}
                className="flex gap-3 rounded-xl border border-border/80 bg-background p-3 transition-colors hover:border-orange-200"
              >
                <div className="w-24 shrink-0 overflow-hidden rounded-lg">
                  <FoodImage
                    name={item.name}
                    src={item.image}
                    aspectRatio="4/3"
                    className="rounded-lg"
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                  <div>
                    <h3 className="truncate text-sm font-semibold text-foreground">
                      {item.name}
                    </h3>
                    <p className="line-clamp-2 text-xs text-muted-foreground">
                      {item.description}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-foreground tabular-nums">
                      {formatCurrency(item.price)}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="brand"
                      disabled={disabled}
                      loading={isAdding}
                      onClick={() => void handleQuickOrCustomAdd(item)}
                      className="min-h-[36px]"
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                      {hasOptions ? "Customize" : "Add"}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Customization modal for variants/addons */}
      <Dialog
        open={Boolean(customItem)}
        onOpenChange={(open) => !open && !submittingCustom && setCustomItem(null)}
      >
        <DialogContent className="sm:max-w-md rounded-2xl max-h-[85vh] overflow-y-auto">
          {customItem && (
            <form onSubmit={handleConfirmCustomAdd} className="space-y-4">
              <DialogHeader>
                <DialogTitle>{customItem.name}</DialogTitle>
                <DialogDescription>
                  Base price {formatCurrency(customItem.price)} · Server will validate cap and availability.
                </DialogDescription>
              </DialogHeader>

              {customItem.variants && customItem.variants.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm font-semibold">Choose option</Label>
                  <div className="space-y-1.5">
                    {customItem.variants.map((v) => (
                      <label
                        key={v._id}
                        className={`flex cursor-pointer items-center justify-between rounded-xl border p-3 text-sm ${
                          selectedVariantId === v._id
                            ? "border-orange-500 bg-orange-50/70"
                            : "border-border"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="group-item-variant"
                            value={v._id}
                            checked={selectedVariantId === v._id}
                            onChange={() => setSelectedVariantId(v._id)}
                            className="accent-orange-600"
                          />
                          <span className="font-medium text-foreground">{v.name}</span>
                        </span>
                        <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                          {v.price > 0 ? `+${formatCurrency(v.price)}` : "Included"}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {customItem.addons && customItem.addons.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-sm font-semibold">Add-ons (optional)</Label>
                  <div className="space-y-1.5">
                    {customItem.addons.map((a) => {
                      const checked = selectedAddonIds.includes(a._id);
                      return (
                        <label
                          key={a._id}
                          className="flex cursor-pointer items-center justify-between rounded-xl border border-border p-3 text-sm"
                        >
                          <span className="flex items-center gap-2.5">
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(next) =>
                                setSelectedAddonIds((prev) =>
                                  next
                                    ? [...prev, a._id]
                                    : prev.filter((id) => id !== a._id),
                                )
                              }
                            />
                            <span className="font-medium text-foreground">{a.name}</span>
                          </span>
                          <span className="text-xs font-semibold text-muted-foreground tabular-nums">
                            +{formatCurrency(a.price)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="group-custom-qty">Quantity</Label>
                  <Input
                    id="group-custom-qty"
                    type="number"
                    min={1}
                    max={50}
                    value={qty}
                    onChange={(e) =>
                      setQty(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                    }
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="group-custom-notes">Notes (optional)</Label>
                  <Textarea
                    id="group-custom-notes"
                    rows={2}
                    maxLength={300}
                    placeholder="e.g. less spicy, no onions"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="resize-none"
                  />
                </div>
              </div>

              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCustomItem(null)}
                  disabled={submittingCustom}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="brand"
                  loading={submittingCustom}
                  loadingText="Adding…"
                >
                  Add to Group Cart
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default GroupMenuBrowser;

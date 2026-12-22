import React, { useEffect, useState } from "react";
import menuService, { NutritionData } from "@/services/menuService";
import { Flame, Info } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

interface NutritionEstimateBlockProps {
  itemId: string;
}

export const NutritionEstimateBlock: React.FC<NutritionEstimateBlockProps> = ({
  itemId,
}) => {
  const [nutrition, setNutrition] = useState<NutritionData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);

    menuService
      .getDishNutrition(itemId)
      .then((res) => {
        if (isMounted && res.success && res.data) {
          setNutrition(res.data);
        }
      })
      .catch(() => {
        // Silently degrade
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [itemId]);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-xs">
        <Skeleton className="h-4 w-32 mb-2" />
        <Skeleton className="h-6 w-48" />
      </div>
    );
  }

  if (!nutrition || !nutrition.enabled || nutrition.source === "none") {
    return null;
  }

  // Honest "unavailable" state for low-confidence or unlisted dishes
  if (nutrition.source === "unavailable" || nutrition.status === "unavailable") {
    return (
      <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Flame className="h-4 w-4 text-gray-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-900">
              Nutrition Information
            </h3>
          </div>
          <span className="rounded-md bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-600">
            Unavailable
          </span>
        </div>
        <p className="mt-2 text-xs text-gray-500">
          Nutrition information is unavailable for this dish. Neither restaurant-supplied facts nor a high-confidence food composition table match exist.
        </p>
      </div>
    );
  }

  const isVendor = nutrition.source === "vendor";
  const calDisplay = isVendor
    ? `${nutrition.calories} kcal`
    : nutrition.caloriesMin && nutrition.caloriesMax
      ? `${nutrition.caloriesMin} – ${nutrition.caloriesMax} kcal`
      : null;

  if (!calDisplay) {
    return null;
  }

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame className="h-4 w-4 text-orange-500" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-900">
            {isVendor ? "Nutrition Facts" : "Nutrition (Estimate)"}
          </h3>
        </div>
        <span className="rounded-md bg-orange-50 px-2 py-0.5 text-[10px] font-medium text-orange-700">
          {nutrition.label || (isVendor ? "Provided by restaurant" : "Estimate")}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-2">
        <span className="text-xl font-extrabold text-gray-900 tracking-tight">
          {calDisplay}
        </span>
        <span className="text-xs text-muted-foreground">
          per serving ({nutrition.servingSize || "1 portion"})
        </span>
      </div>

      {(nutrition.proteinGrams !== undefined ||
        nutrition.carbsGrams !== undefined ||
        nutrition.fatGrams !== undefined) && (
        <div className="mt-3 grid grid-cols-3 gap-2 text-center border-t border-gray-100 pt-2.5">
          {nutrition.proteinGrams !== undefined && (
            <div className="rounded-lg bg-gray-50 py-1 px-2">
              <span className="text-[10px] uppercase font-semibold text-gray-400 block">
                Protein
              </span>
              <span className="text-xs font-bold text-gray-800">
                {isVendor ? `${nutrition.proteinGrams}g` : `~${nutrition.proteinGrams}g`}
              </span>
            </div>
          )}
          {nutrition.carbsGrams !== undefined && (
            <div className="rounded-lg bg-gray-50 py-1 px-2">
              <span className="text-[10px] uppercase font-semibold text-gray-400 block">
                Carbs
              </span>
              <span className="text-xs font-bold text-gray-800">
                {isVendor ? `${nutrition.carbsGrams}g` : `~${nutrition.carbsGrams}g`}
              </span>
            </div>
          )}
          {nutrition.fatGrams !== undefined && (
            <div className="rounded-lg bg-gray-50 py-1 px-2">
              <span className="text-[10px] uppercase font-semibold text-gray-400 block">
                Fat
              </span>
              <span className="text-xs font-bold text-gray-800">
                {isVendor ? `${nutrition.fatGrams}g` : `~${nutrition.fatGrams}g`}
              </span>
            </div>
          )}
        </div>
      )}

      {!isVendor && (nutrition.portionAssumption || nutrition.sourceCitation) && (
        <div className="mt-2.5 space-y-1 rounded-lg bg-gray-50 p-2 text-[10px] text-gray-600">
          {nutrition.portionAssumption && (
            <p className="flex items-start gap-1">
              <Info className="h-3 w-3 shrink-0 mt-0.5 text-gray-400" />
              <span>{nutrition.portionAssumption}</span>
            </p>
          )}
          {nutrition.sourceCitation && (
            <p className="text-gray-500">
              <strong className="font-semibold text-gray-600">Source:</strong>{" "}
              {nutrition.sourceCitation}
            </p>
          )}
        </div>
      )}

      <p className="mt-2 text-[10px] text-gray-400 italic">
        {isVendor
          ? "Provided directly by the restaurant. Actual values may vary slightly by preparation."
          : "Estimate based on published food composition tables (±15% portion variance). Not medical or allergen advice."}
      </p>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import {
  InteractiveCard,
  InteractiveCardAction,
  InteractiveCardLink,
} from '@/components/ui/InteractiveCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { FoodImage } from '@/components/ui/FoodImage';
import { useCart, type CartItem } from '@/contexts/CartContext';
import recommendationService from '@/services/recommendationService';
import type { PairingItem } from '@/services/menuService';
import { toast } from '@/lib/toast';
import { Plus, Sparkles } from 'lucide-react';

interface CheckoutRecommendationsSectionProps {
  limit?: number;
  title?: string;
}

export const CheckoutRecommendationsSection: React.FC<
  CheckoutRecommendationsSectionProps
> = ({ limit = 4, title = 'Complete Your Meal' }) => {
  const { items, addItem } = useCart();
  const [recommendations, setRecommendations] = useState<PairingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [addingId, setAddingId] = useState<string | null>(null);

  const cartSignature = useMemo(() => {
    const ids = Array.from(new Set(items.map((i: CartItem) => i.menuItemId))).sort();
    const rests = Array.from(new Set(items.map((i: CartItem) => i.restaurantId))).sort();
    return `${ids.join(',')}::${rests.join(',')}`;
  }, [items]);

  useEffect(() => {
    let active = true;
    const [rawItems, rawRests] = cartSignature.split('::');
    const cartItemIds = rawItems ? rawItems.split(',').filter(Boolean) : [];
    const restaurantIds = rawRests ? rawRests.split(',').filter(Boolean) : [];

    if (cartItemIds.length === 0) {
      setRecommendations([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    recommendationService
      .getCheckoutAddOns({
        cartItemIds,
        restaurantIds,
        excludeItemIds: cartItemIds,
        limit,
      })
      .then((res) => {
        if (active && res.success && res.data?.recommendations) {
          setRecommendations(res.data.recommendations);
        }
      })
      .catch(() => {
        if (active) setRecommendations([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [cartSignature, limit]);

  if (loading) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-4">
        <Skeleton className="h-5 w-40 mb-3" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Array.from({ length: Math.min(limit, 4) }).map((_, idx) => (
            <Skeleton key={idx} className="h-40 w-full rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (recommendations.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={title}
      className="rounded-2xl border border-orange-100 bg-orange-50/40 p-4"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-orange-500" />
          <h3 className="text-sm font-bold text-gray-900">{title}</h3>
        </div>
        <span className="text-[11px] text-gray-500">
          Recommended add-ons from your order
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {recommendations.map((rec) => (
          <InteractiveCard
            key={rec.itemId}
            className="flex flex-col justify-between p-2.5 bg-white hover:border-orange-300 transition-colors"
          >
            <div>
              <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-gray-100 mb-2">
                <FoodImage
                  name={rec.name}
                  src={rec.image}
                  aspectRatio="4/3"
                  className="h-full w-full"
                  imgClassName="h-full w-full object-cover"
                />
                {rec.matchReason && (
                  <span className="absolute top-1.5 left-1.5 max-w-[90%] truncate rounded bg-black/65 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                    {rec.matchReason}
                  </span>
                )}
              </div>

              <InteractiveCardLink
                to={`/menu/${rec.restaurant.restaurantId}/${rec.itemId}`}
                className="text-xs font-semibold text-gray-900 line-clamp-1 hover:text-orange-600"
              >
                {rec.name}
              </InteractiveCardLink>
              <p className="text-[10px] text-gray-500 truncate mt-0.5">
                {rec.restaurant.name}
              </p>
            </div>

            <div className="mt-2.5 pt-2 border-t border-gray-100 flex items-center justify-between gap-1">
              <span className="text-xs font-bold text-gray-900">
                ৳{Math.round(rec.price)}
              </span>
              <InteractiveCardAction className="relative z-10">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={addingId === rec.itemId}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setAddingId(rec.itemId);
                    try {
                      await addItem(
                        rec.restaurant.restaurantId,
                        rec.restaurant.name,
                        {
                          menuItemId: rec.itemId,
                          name: rec.name,
                          price: rec.price,
                          image: rec.image,
                          quantity: 1,
                          variants: [],
                          addons: [],
                        },
                      );
                      toast.success('Added to your order', {
                        description: `${rec.name} · ৳${Math.round(rec.price)}`,
                      });
                    } finally {
                      setAddingId(null);
                    }
                  }}
                  className="h-8 min-w-[60px] px-2 text-xs font-semibold border-orange-200 text-orange-700 hover:bg-orange-50 hover:border-orange-400"
                >
                  <Plus className="h-3.5 w-3.5 mr-0.5" />
                  Add
                </Button>
              </InteractiveCardAction>
            </div>
          </InteractiveCard>
        ))}
      </div>
    </section>
  );
};

import React, { useEffect, useState } from 'react';
import {
  InteractiveCard,
  InteractiveCardAction,
  InteractiveCardLink,
} from '@/components/ui/InteractiveCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { FoodImage } from '@/components/ui/FoodImage';
import { useAuth } from '@/contexts/AuthContext';
import { useCart } from '@/contexts/CartContext';
import recommendationService from '@/services/recommendationService';
import type { PairingItem } from '@/services/menuService';
import { toast } from '@/lib/toast';
import { Plus, Sparkles, Star } from 'lucide-react';

export const ForYouRecommendationsSection: React.FC = () => {
  const { isAuthenticated, user } = useAuth();
  const { addItem } = useCart();
  const [items, setItems] = useState<PairingItem[]>([]);
  const [personalized, setPersonalized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    recommendationService
      .getForYou({ limit: 8 })
      .then((res) => {
        if (active && res.success && res.data?.recommendations) {
          setItems(res.data.recommendations);
          setPersonalized(Boolean(res.data.personalized));
        }
      })
      .catch(() => {
        if (active) setItems([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAuthenticated, user?.id]);

  if (loading) {
    return (
      <section className="py-10 bg-gray-50/70">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <Skeleton className="h-7 w-56 mb-6" />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-60 w-full rounded-2xl" />
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (items.length === 0) {
    return null;
  }

  return (
    <section className="py-10 sm:py-12 bg-gray-50/70">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 mb-6">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-orange-600 mb-1">
              <Sparkles className="h-3.5 w-3.5" />
              {personalized ? 'Personalized Picks' : 'Curated Discovery'}
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold text-gray-900 tracking-tight">
              {personalized ? 'Recommended For You' : 'Trending Dishes to Try'}
            </h2>
          </div>
          <p className="text-sm text-gray-500">
            {personalized
              ? 'Tailored from your order patterns and dish preferences'
              : 'Popular dishes across top Sylhet kitchens'}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {items.map((dish) => (
            <InteractiveCard
              key={dish.itemId}
              className="flex flex-col justify-between p-3 bg-white hover:border-orange-200 transition-all"
            >
              <div>
                <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-gray-100 mb-3">
                  <FoodImage
                    name={dish.name}
                    src={dish.image}
                    aspectRatio="4/3"
                    className="h-full w-full"
                    imgClassName="h-full w-full object-cover"
                  />
                  {dish.matchReason && (
                    <span className="absolute top-2 left-2 rounded-md bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-white">
                      {dish.matchReason}
                    </span>
                  )}
                </div>

                <InteractiveCardLink
                  to={`/menu/${dish.restaurant.restaurantId}/${dish.itemId}`}
                  className="font-semibold text-sm text-gray-900 line-clamp-1 hover:text-orange-600 transition-colors"
                >
                  {dish.name}
                </InteractiveCardLink>

                <div className="mt-1 flex items-center justify-between gap-1 text-xs text-gray-500">
                  <span className="truncate">{dish.restaurant.name}</span>
                  {typeof dish.restaurant.rating?.average === 'number' &&
                    dish.restaurant.rating.average > 0 && (
                      <span className="inline-flex items-center gap-0.5 font-semibold text-gray-700 shrink-0">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        {dish.restaurant.rating.average.toFixed(1)}
                      </span>
                    )}
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-gray-900">
                  ৳{Math.round(dish.price)}
                </span>

                <InteractiveCardAction className="relative z-10">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={addingId === dish.itemId}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setAddingId(dish.itemId);
                      try {
                        await addItem(
                          dish.restaurant.restaurantId,
                          dish.restaurant.name,
                          {
                            menuItemId: dish.itemId,
                            name: dish.name,
                            price: dish.price,
                            image: dish.image,
                            quantity: 1,
                            variants: [],
                            addons: [],
                          },
                        );
                        toast.success('Added to cart', {
                          description: `${dish.name} from ${dish.restaurant.name}`,
                        });
                      } finally {
                        setAddingId(null);
                      }
                    }}
                    className="h-9 min-w-[68px] px-2.5 text-xs font-semibold border-orange-200 text-orange-700 hover:bg-orange-50"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add
                  </Button>
                </InteractiveCardAction>
              </div>
            </InteractiveCard>
          ))}
        </div>
      </div>
    </section>
  );
};

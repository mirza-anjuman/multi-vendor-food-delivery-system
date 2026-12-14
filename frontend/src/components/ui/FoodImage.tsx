import React, { memo, useEffect, useMemo, useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { resolveFoodImage, getGenericFoodPlaceholder } from '@/utils/foodImage';
import { cn } from '@/utils/cn';

export interface FoodImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  name: string;
  src?: string | null;
  aspectRatio?: '4/3' | '1/1' | '16/9' | 'auto';
  className?: string;
  imgClassName?: string;
  showFallbackBadge?: boolean;
}

export const FoodImage: React.FC<FoodImageProps> = memo(({
  name,
  src: rawSrc,
  aspectRatio = '4/3',
  className,
  imgClassName,
  showFallbackBadge = false,
  alt,
  loading = 'lazy',
  decoding = 'async',
  ...props
}) => {
  // Resolved canonical fallback for this dish name
  const canonicalFallback = useMemo(() => resolveFoodImage(name), [name]);
  const genericPlaceholder = useMemo(() => getGenericFoodPlaceholder(), []);

  // Track if primary image failed or if fallbacks failed
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);
  const [genericFailed, setGenericFailed] = useState(false);

  // Reset failures if src changes
  useEffect(() => {
    setPrimaryFailed(false);
    setFallbackFailed(false);
    setGenericFailed(false);
  }, [rawSrc, name]);

  const hasPrimary = Boolean(rawSrc && rawSrc.trim());

  let activeSrc: string | null;
  let isUsingFallback = false;

  if (hasPrimary && !primaryFailed) {
    activeSrc = rawSrc!;
  } else if (canonicalFallback && !fallbackFailed) {
    activeSrc = canonicalFallback.src;
    isUsingFallback = true;
  } else if (!genericFailed) {
    activeSrc = genericPlaceholder;
    isUsingFallback = true;
  } else {
    activeSrc = null;
    isUsingFallback = true;
  }

  const handleImageError = () => {
    if (hasPrimary && !primaryFailed) {
      setPrimaryFailed(true);
    } else if (canonicalFallback && !fallbackFailed) {
      setFallbackFailed(true);
    } else if (!genericFailed) {
      setGenericFailed(true);
    }
  };

  const aspectClass =
    aspectRatio === '4/3'
      ? 'aspect-[4/3]'
      : aspectRatio === '1/1'
      ? 'aspect-square'
      : aspectRatio === '16/9'
      ? 'aspect-video'
      : '';

  return (
    <div className={cn('relative overflow-hidden bg-orange-50/60 flex items-center justify-center select-none', aspectClass, className)}>
      {activeSrc ? (
        <img
          src={activeSrc}
          alt={alt || name || 'Food item'}
          loading={loading}
          decoding={decoding}
          onError={handleImageError}
          className={cn('w-full h-full object-cover transition-opacity duration-200', imgClassName)}
          {...props}
        />
      ) : (
        <div
          role="img"
          aria-label={alt || name || 'Food item'}
          className="flex h-full w-full items-center justify-center bg-gradient-to-br from-orange-50 to-amber-100/70 text-orange-400"
        >
          <UtensilsCrossed className="h-1/3 w-1/3 min-h-[18px] min-w-[18px] max-h-8 max-w-8" aria-hidden="true" />
        </div>
      )}

      {showFallbackBadge && isUsingFallback && activeSrc && (
        <span
          className="absolute bottom-2 right-2 bg-black/60 backdrop-blur-xs text-white text-[10px] px-1.5 py-0.5 rounded font-medium select-none pointer-events-none z-10"
          title="Sample photo for this dish"
        >
          Sample photo
        </span>
      )}
    </div>
  );
});

FoodImage.displayName = 'FoodImage';
export default FoodImage;

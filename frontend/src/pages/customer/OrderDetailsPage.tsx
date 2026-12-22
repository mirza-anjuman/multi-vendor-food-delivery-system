/**
 * OrderDetailsPage – single order view with status timeline, items,
 * restaurant review, and driver rating.
 */
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Textarea } from '@/components/ui/textarea';
import { useCart } from '@/contexts/CartContext';
import { useConfirm } from '@/contexts/ConfirmContext';
import { useSocketContext } from '@/contexts/SocketContext';
import { toast } from '@/lib/toast';
import orderService from '@/services/orderService';
import reviewService from '@/services/reviewService';
import riderService from '@/services/riderService';
import { LiveTrackingPanel } from '@/components/orders/LiveTrackingPanel';
import type {
  GroupOrderDetailView,
  Order,
  OrderLiveDriver,
  OrderLiveDriverProfile,
  OrderStatus,
  StatusHistoryEntry,
} from '@/types/order';
import { FoodImage } from '@/components/ui/FoodImage';
import { formatCurrency, formatDateTime } from '@/utils/format';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Banknote,
  Bike,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  HelpCircle,
  Loader2,
  MapPin,
  Package,
  Receipt,
  RefreshCw,
  Star,
  Users,
  UtensilsCrossed,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LocalPaymentGatewayModal } from '@/components/payment/LocalPaymentGatewayModal';
import { cn } from '@/utils/cn';

const STATUS_STEPS: OrderStatus[] = [
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'picked_up',
  'delivered',
];

const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  preparing: 'Preparing',
  ready: 'Ready for Pickup',
  picked_up: 'On the Way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const buildReceiptFileName = (orderNumber: string): string => {
  const safeOrderNumber = orderNumber.replace(/[^a-zA-Z0-9-_]+/g, '_');
  return `receipt-${safeOrderNumber}.pdf`;
};

const StarRating = ({
  value,
  onChange,
  hoverValue,
  onHover,
  size = 'md',
  disabled = false,
}: {
  value: number;
  onChange?: (v: number) => void;
  hoverValue?: number;
  onHover?: (v: number) => void;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
}) => {
  const sizeClasses = { sm: 'h-4 w-4', md: 'h-6 w-6', lg: 'h-8 w-8' };
  return (
    <div className="flex gap-0.5">
      {[1, 2, 3, 4, 5].map((star) => {
        const active = (hoverValue || value) >= star;
        return (
          <button
            key={star}
            type="button"
            disabled={disabled}
            onMouseEnter={() => onHover?.(star)}
            onMouseLeave={() => onHover?.(0)}
            onClick={() => onChange?.(star)}
            className={`p-0.5 focus:outline-none transition-transform ${
              !disabled ? 'hover:scale-110' : ''
            } ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
          >
            <Star
              className={`${sizeClasses[size]} transition-colors ${
                active
                  ? 'text-orange-400 fill-orange-400'
                  : 'text-gray-200 fill-gray-200'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
};

const OrderDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { addItem: addToCart } = useCart();
  const confirm = useConfirm();
  const { socket, watchOrderLocation } = useSocketContext();
  const receiptRef = useRef<HTMLDivElement>(null);

  const [order, setOrder] = useState<Order | null>(null);
  const [groupOrderView, setGroupOrderView] = useState<GroupOrderDetailView | null>(null);
  const [liveDriver, setLiveDriver] = useState<OrderLiveDriver | null>(null);
  const [liveDriverProfile, setLiveDriverProfile] =
    useState<OrderLiveDriverProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  useEffect(() => {
    if (
      searchParams.get('pay') === 'now' ||
      searchParams.get('pay') === 'retry' ||
      searchParams.get('openPayment') === 'true'
    ) {
      setShowPaymentModal(true);
    }
  }, [searchParams]);

  // Restaurant review state
  const [existingReview, setExistingReview] = useState<Order['_id'] | null>(null);
  const [reviewStars, setReviewStars] = useState(0);
  const [reviewHover, setReviewHover] = useState(0);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);

  // Driver rating state
  const [existingDriverRating, setExistingDriverRating] =
    useState<Order['_id'] | null>(null);
  const [ratingStars, setRatingStars] = useState(0);
  const [ratingHover, setRatingHover] = useState(0);
  const [ratingComment, setRatingComment] = useState('');
  const [ratingSubmitted, setRatingSubmitted] = useState(false);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    const res = await orderService.getOrderById(id);
    if (res.success && res.data) {
      setOrder(res.data.order);
      setGroupOrderView(res.data.groupOrderView ?? null);
      setLiveDriver(res.data.driver ?? null);
      setLiveDriverProfile(res.data.driverProfile ?? null);
      if (res.data.review) {
        setExistingReview(res.data.review as unknown as Order['_id']);
        setReviewStars(res.data.review.rating);
        setReviewComment(res.data.review.comment);
        setReviewTitle(res.data.review.title || '');
        setReviewSubmitted(true);
      }
      if (res.data.driverRating) {
        setExistingDriverRating(res.data.driverRating as unknown as Order['_id']);
        setRatingStars(res.data.driverRating.rating);
        setRatingComment(res.data.driverRating.comment || '');
        setRatingSubmitted(true);
      }
    } else {
      toast.error('Error', {
        description: res.message || 'Order not found.',
      });
    }
    setLoading(false);
  }, [id]);

  useEffect(() => {
    fetchOrder();
  }, [fetchOrder]);

  // Silent refetch (no loading flash) — used when a rider is assigned so the
  // rider card + driver chat appear without a full-page spinner.
  const refreshSilently = useCallback(async () => {
    if (!id) return;
    const res = await orderService.getOrderById(id);
    if (res.success && res.data) {
      setOrder(res.data.order);
      setGroupOrderView(res.data.groupOrderView ?? null);
      setLiveDriver(res.data.driver ?? null);
      setLiveDriverProfile(res.data.driverProfile ?? null);
    }
  }, [id]);

  // Live order status updates via socket
  useEffect(() => {
    if (!socket || !id) return;
    const matches = (oid: string) => oid === id || oid === order?._id;

    const statusHandler = (data: { _id: string; newStatus: OrderStatus }) => {
      if (!matches(data._id)) return;
      setOrder((prev) => (prev ? { ...prev, status: data.newStatus } : prev));
      if (data.newStatus === 'picked_up' && order?._id) {
        watchOrderLocation(order._id);
      }
    };
    const stageHandler = (data: { _id: string; deliveryStage: string }) => {
      if (!matches(data._id)) return;
      setOrder((prev) =>
        prev ? { ...prev, deliveryStage: data.deliveryStage as Order['deliveryStage'] } : prev,
      );
    };
    const riderHandler = (data: { _id: string }) => {
      if (matches(data._id)) refreshSilently();
    };
    const paymentHandler = (data: {
      orderId: string;
      paymentStatus: string;
      transactionId?: string;
      paymentMethod?: string;
    }) => {
      if (matches(data.orderId)) {
        setOrder((prev) =>
          prev
            ? {
                ...prev,
                paymentStatus: 'paid',
                transactionId: data.transactionId || prev.transactionId,
                paymentMethod: data.paymentMethod || prev.paymentMethod,
              }
            : prev,
        );
      }
    };

    socket.on('orderStatusUpdate', statusHandler);
    socket.on('order:stageUpdate', stageHandler);
    socket.on('order:riderAssigned', riderHandler);
    socket.on('order:paid', paymentHandler);
    return () => {
      socket.off('orderStatusUpdate', statusHandler);
      socket.off('order:stageUpdate', stageHandler);
      socket.off('order:riderAssigned', riderHandler);
      socket.off('order:paid', paymentHandler);
    };
  }, [socket, id, order?._id, watchOrderLocation, refreshSilently]);

  // Watch driver location when order is picked_up
  useEffect(() => {
    if (order?.status === 'picked_up' && order?._id) {
      watchOrderLocation(order._id);
    }
  }, [order?.status, order?._id, watchOrderLocation]);

  const handleCancel = async () => {
    if (!order) return;
    const isConfirmed = await confirm({
      title: 'Cancel Order?',
      description: `Are you sure you want to cancel order ${order.orderNumber}? This action cannot be undone.`,
      confirmLabel: 'Yes, Cancel Order',
      cancelLabel: 'Keep Order',
      variant: 'destructive',
    });
    if (!isConfirmed) return;

    setCancelling(true);
    const res = await orderService.cancelOrder(order._id);
    setCancelling(false);
    if (res.success && res.data) {
      setOrder(res.data.order);
      toast.success('Order cancelled');
    } else {
      toast.error('Cannot cancel', {
        description: res.message || 'Failed to cancel.',
      });
    }
  };

  const handleReorder = async () => {
    if (!order) return;
    setReordering(true);
    const res = await orderService.reorder(order._id);
    setReordering(false);
    if (res.success && res.data) {
      const reorderItems = res.data.items;
      const restId =
        typeof order.restaurantId === 'string'
          ? order.restaurantId
          : order.restaurantId._id;
      const restName =
        typeof order.restaurantId === 'string' ? '' : order.restaurantId.name;
      const unavailableItems = reorderItems.filter((item) => !item.isAvailable);

      if (unavailableItems.length === reorderItems.length) {
        toast.error('Reorder unavailable', {
          description:
            unavailableItems[0]?.unavailableReason ||
            'All items from this order are currently unavailable.',
        });
        return;
      }

      if (unavailableItems.length > 0) {
        toast.error('Some items were skipped', {
          description: `${unavailableItems.length} item(s) are unavailable and were not added to cart.`,
        });
      }

      for (const item of reorderItems) {
        if (!item.isAvailable) continue;

        await addToCart(restId, restName, {
          itemKey: `${item.menuItemId}::r`,
          menuItemId: item.menuItemId,
          name: item.name,
          price: item.price,
          image: item.image || '',
          quantity: item.quantity,
          variants: item.variants || [],
          addons: item.addons || [],
        });
      }

      toast.success('Items added to cart', {
        description: 'You can review and checkout from your cart.',
      });
      navigate('/cart');
    } else {
      toast.error('Reorder failed', {
        description: res.message || 'Could not reorder.',
      });
    }
  };

  const handleDownloadReceipt = useCallback(async () => {
    if (!receiptRef.current || !order) return;

    try {
      toast.info('Preparing receipt', {
        description: 'Generating your PDF receipt. Please wait...',
      });

      const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([
        import('html2canvas'),
        import('jspdf'),
      ]);

      const canvas = await html2canvas(receiptRef.current, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
      });

      const imgData = canvas.toDataURL('image/png');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const usableWidth = pageWidth - margin * 2;
      const usableHeight = pageHeight - margin * 2;
      const imageHeight = (canvas.height * usableWidth) / canvas.width;

      let remainingHeight = imageHeight;
      let position = margin;

      pdf.addImage(
        imgData,
        'PNG',
        margin,
        position,
        usableWidth,
        imageHeight,
        undefined,
        'FAST',
      );

      remainingHeight -= usableHeight;

      while (remainingHeight > 0) {
        pdf.addPage();
        position = remainingHeight - imageHeight + margin;
        pdf.addImage(
          imgData,
          'PNG',
          margin,
          position,
          usableWidth,
          imageHeight,
          undefined,
          'FAST',
        );
        remainingHeight -= usableHeight;
      }

      pdf.save(buildReceiptFileName(order.orderNumber));
    } catch {
      toast.error('Download failed', {
        description: 'Could not generate the receipt PDF.',
      });
    }
  }, [order]);

  const handleReviewSubmit = async () => {
    if (!order || reviewStars === 0) return;
    setReviewSubmitting(true);
    const res = await reviewService.createReview({
      orderId: order._id,
      rating: reviewStars,
      title: reviewTitle.trim() || undefined,
      comment: reviewComment.trim(),
    });
    setReviewSubmitting(false);
    if (res.success) {
      setReviewSubmitted(true);
      toast.success('Review submitted', {
        description: 'Thank you for reviewing your meal!',
      });
    } else {
      toast.error('Failed to submit review', {
        description: res.message || 'Please try again.',
      });
    }
  };

  const handleRatingSubmit = async () => {
    if (!order || ratingStars === 0) return;
    setRatingSubmitting(true);
    const res = await riderService.submitRating({
      orderId: order._id,
      rating: ratingStars,
      comment: ratingComment.trim() || undefined,
    });
    setRatingSubmitting(false);
    if (res.success) {
      setRatingSubmitted(true);
      toast.success('Rating submitted', {
        description: 'Thank you for your feedback!',
      });
    } else {
      toast.error('Failed to submit rating', {
        description: res.message || 'Please try again.',
      });
    }
  };

  const isGroupOrder = Boolean(order?.groupCartId || groupOrderView);
  const isOrderHost = !isGroupOrder || Boolean(groupOrderView?.isHost);

  const canCancel =
    isOrderHost &&
    order &&
    (order.status === 'pending' || order.status === 'confirmed');

  const restaurantName =
    order && typeof order.restaurantId !== 'string'
      ? order.restaurantId.name
      : '';

  const currentStepIdx = order
    ? order.status === 'cancelled'
      ? -1
      : STATUS_STEPS.indexOf(order.status)
    : -1;

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <Loader2 className="h-8 w-8 animate-spin text-orange-500" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-12">
        <EmptyState
          icon={Package}
          title="Order not found"
          description="We couldn't find the order you are looking for."
          action={{
            label: "Back to Orders",
            onClick: () => navigate('/orders'),
          }}
        />
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-8">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate('/orders')}
          className="mb-4"
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          All Orders
        </Button>

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-gray-900">
                {order.orderNumber}
              </h1>
              <StatusBadge status={order.status} size="sm" />
              {isGroupOrder && <StatusBadge status="group_order" size="sm" />}
              {order.isScheduled && order.scheduledFor && (
                <StatusBadge status="scheduled" size="sm" />
              )}
            </div>
            <p className="text-sm text-gray-500">
              Placed on {formatDateTime(order.createdAt)}
              {order.isScheduled && order.scheduledFor
                ? ` · Scheduled delivery: ${formatDateTime(order.scheduledFor)}`
                : ''}
            </p>
            {order.isScheduled &&
              order.scheduledReleaseStatus === 'awaiting_release' &&
              order.scheduledReleaseAt &&
              order.status !== 'cancelled' && (
                <p className="text-xs text-blue-700 mt-1">
                  Kitchen release scheduled at {formatDateTime(order.scheduledReleaseAt)} (Asia/Dhaka).
                </p>
              )}
          </div>
          <div className="flex gap-2 flex-wrap">
            {canCancel && (
              <Button
                variant="outline"
                size="sm"
                loading={cancelling}
                loadingText="Cancelling..."
                onClick={handleCancel}
                className="text-red-600 border-red-200 hover:bg-red-50"
              >
                <XCircle className="mr-1 h-4 w-4" />
                Cancel
              </Button>
            )}
            {isOrderHost && order.status === 'delivered' && (
              <Button
                variant="outline"
                size="sm"
                loading={reordering}
                loadingText="Reordering..."
                onClick={handleReorder}
              >
                <RefreshCw className="mr-1 h-4 w-4" />
                Reorder
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadReceipt}
              className="border-orange-200 text-orange-600 hover:bg-orange-50"
            >
              <Download className="mr-1 h-4 w-4" />
              Download Receipt
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/support/new?type=order_issue&orderId=${order._id}`)}
              className="border-blue-200 text-blue-600 hover:bg-blue-50"
            >
              <HelpCircle className="mr-1 h-4 w-4" />
              Need Help?
            </Button>
          </div>
        </div>
        {/* Live tracking — host gets full map + rider/vendor chat; non-host gets privacy-safe status summary */}
        {['confirmed', 'preparing', 'ready', 'picked_up'].includes(
          order.status,
        ) &&
          (isOrderHost ? (
            <div className="mb-6">
              <LiveTrackingPanel
                order={order}
                driver={liveDriver}
                driverProfile={liveDriverProfile}
              />
            </div>
          ) : (
            <Card className="mb-6 p-4 border-orange-200 bg-orange-50/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                  <Users className="h-4 w-4 text-orange-600" />
                  <span>
                    Group Order Live Status
                    {groupOrderView?.inviteCode ? ` · ${groupOrderView.inviteCode}` : ''}
                  </span>
                </div>
                {liveDriver && (
                  <span className="text-xs text-gray-600">
                    Rider: {liveDriver.firstName} {liveDriver.lastName}
                    {liveDriverProfile?.vehicleType
                      ? ` (${liveDriverProfile.vehicleType})`
                      : ''}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-gray-600">
                Status updates stream live as your order moves to delivery. Full delivery address and host-level order controls remain private to the host.
              </p>
            </Card>
          ))}

        <div ref={receiptRef} className="space-y-6">
          {order.status !== 'cancelled' ? (
            <Card className="p-5">
              <h3 className="text-sm font-medium text-gray-500 mb-4">
                Order Progress
              </h3>
              <div className="flex items-center gap-1">
                {STATUS_STEPS.map((s, idx) => (
                  <div
                    key={s}
                    className="flex items-center flex-1 last:flex-initial"
                  >
                    <div className="flex flex-col items-center">
                      <div
                        className={`h-7 w-7 rounded-full flex items-center justify-center text-xs font-bold ${
                          idx <= currentStepIdx
                            ? 'bg-orange-500 text-white'
                            : 'bg-gray-100 text-gray-400'
                        }`}
                      >
                        {idx <= currentStepIdx ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : (
                          idx + 1
                        )}
                      </div>
                      <span className="text-[10px] text-gray-500 mt-1 text-center hidden sm:block">
                        {STATUS_LABEL[s]}
                      </span>
                    </div>
                    {idx < STATUS_STEPS.length - 1 && (
                      <div
                        className={`h-0.5 flex-1 mx-1 ${
                          idx < currentStepIdx ? 'bg-orange-400' : 'bg-gray-200'
                        }`}
                      />
                    )}
                  </div>
                ))}
              </div>
            </Card>
          ) : (
            <Card className="p-5 border-red-200 bg-red-50">
              <p className="text-red-700 font-semibold flex items-center gap-2">
                <XCircle className="h-5 w-5" />
                Order Cancelled
              </p>
              {order.cancelReason && (
                <p className="text-sm text-red-600 mt-1">
                  Reason: {order.cancelReason}
                </p>
              )}
            </Card>
          )}

          <Card className="p-5">
            <h3 className="text-sm font-medium text-gray-500 mb-3">
              {isGroupOrder ? 'Group Order Items' : 'Items'}
            </h3>
            <div className="space-y-3">
              {order.items.map((item, idx) => (
                <div
                  key={idx}
                  className="flex justify-between items-center text-sm"
                >
                  <div className="flex items-center gap-3">
                    <FoodImage
                      name={item.name}
                      src={item.image}
                      aspectRatio="1/1"
                      className="h-10 w-10 rounded-lg shrink-0"
                      imgClassName="h-10 w-10 rounded-lg object-cover"
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-gray-800 font-medium">
                          {item.quantity}× {item.name}
                        </p>
                        {item.addedBy?.name && (
                          <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-semibold text-orange-700">
                            {item.addedBy.name}
                          </span>
                        )}
                      </div>
                      {item.variants && item.variants.length > 0 && (
                        <p className="text-xs text-gray-500">
                          {item.variants.map((v) => v.name).join(', ')}
                        </p>
                      )}
                    </div>
                  </div>
                  <span className="font-medium text-gray-900">
                    {formatCurrency(item.itemTotal ?? item.price * item.quantity)}
                  </span>
                </div>
              ))}
            </div>

            <div className="border-t mt-4 pt-3 text-sm space-y-1">
              <div className="flex justify-between text-gray-600">
                <span>Subtotal</span>
                <span>{formatCurrency(order.subtotal)}</span>
              </div>
              <div className="flex justify-between text-gray-600">
                <span>Tax</span>
                <span>{formatCurrency(order.tax)}</span>
              </div>
              <div className="flex justify-between items-center text-gray-600">
                <span className="flex items-center gap-1.5">
                  <span>Delivery</span>
                  {order.deliveryDistanceKm != null && (
                    <span className="text-xs text-muted-foreground font-normal">
                      ({order.deliveryDistanceKm.toFixed(1)} km)
                    </span>
                  )}
                  {order.deliveryCampaignSnapshot?.name && (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-100 text-emerald-800">
                      {order.deliveryCampaignSnapshot.name}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1.5 font-medium">
                  {order.deliveryFeeDiscount != null && order.deliveryFeeDiscount > 0 && (
                    <span className="line-through text-xs text-gray-400">
                      {formatCurrency(order.deliveryFeeOriginal ?? (order.deliveryFee + order.deliveryFeeDiscount))}
                    </span>
                  )}
                  <span className={order.deliveryFee === 0 ? "text-emerald-600 font-semibold" : ""}>
                    {order.deliveryFee === 0 ? "FREE" : formatCurrency(order.deliveryFee)}
                  </span>
                </span>
              </div>
              {order.discount > 0 && (
                <div className="flex justify-between text-green-600">
                  <span>Discount</span>
                  <span>-{formatCurrency(order.discount)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-gray-900 pt-1 border-t">
                <span>Total</span>
                <span>{formatCurrency(order.total)}</span>
              </div>
            </div>
          </Card>

          {/* Group Order Per-Person Receipt / Personal Receipt */}
          {isGroupOrder && groupOrderView && (
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-gray-800 flex items-center gap-2">
                  <Receipt className="h-4 w-4 text-orange-600" />
                  {groupOrderView.isHost
                    ? 'Itemised Receipt by Person'
                    : 'Your Personal Group Receipt'}
                </h3>
                {groupOrderView.paymentMode && (
                  <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">
                    {groupOrderView.paymentMode === 'split_bill'
                      ? 'Split Bill'
                      : 'Host Pays All'}
                  </span>
                )}
              </div>

              {groupOrderView.isHost && groupOrderView.participantBreakdowns ? (
                <div className="space-y-2.5">
                  {groupOrderView.participantBreakdowns.map((b) => {
                    const share = groupOrderView.shares?.find(
                      (s) => s.participantUserId === b.participantUserId,
                    );
                    return (
                      <div
                        key={b.participantUserId}
                        className="rounded-xl border border-gray-100 bg-gray-50/70 p-3 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-gray-900 text-sm">
                            {b.participantName}
                          </span>
                          <div className="flex items-center gap-2">
                            {share ? (
                              <StatusBadge status={share.status} size="sm" />
                            ) : b.isWaived ? (
                              <StatusBadge status="waived" size="sm" />
                            ) : (
                              <StatusBadge status="covered_by_host" size="sm" />
                            )}
                            <span className="font-bold text-gray-900 text-sm tabular-nums">
                              {formatCurrency(b.total)}
                            </span>
                          </div>
                        </div>
                        <p className="text-gray-500">
                          Items {formatCurrency(b.itemsSubtotal)}
                          {b.discount > 0 ? ` · Disc -${formatCurrency(b.discount)}` : ''}
                          {` · Tax ${formatCurrency(b.tax)} · Delivery ${formatCurrency(b.deliveryFee)}`}
                          {b.tip > 0 ? ` · Tip ${formatCurrency(b.tip)}` : ''}
                        </p>
                        {share?.paidByName && (
                          <p className="text-[11px] text-gray-500">
                            Paid by: {share.paidByName}
                            {share.paymentMethod ? ` (${share.paymentMethod.toUpperCase()})` : ''}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : groupOrderView.myReceipt ? (
                <div className="rounded-xl border border-orange-100 bg-orange-50/40 p-4 text-sm space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-gray-900">Your Share Status</span>
                    <StatusBadge status={groupOrderView.myReceipt.status} size="sm" />
                  </div>
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>Your items</span>
                    <span>{formatCurrency(groupOrderView.myReceipt.itemsSubtotal)}</span>
                  </div>
                  {groupOrderView.myReceipt.discount > 0 && (
                    <div className="flex justify-between text-xs text-emerald-700">
                      <span>Discount share</span>
                      <span>-{formatCurrency(groupOrderView.myReceipt.discount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>Tax share</span>
                    <span>{formatCurrency(groupOrderView.myReceipt.tax)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>Delivery share</span>
                    <span>{formatCurrency(groupOrderView.myReceipt.deliveryFee)}</span>
                  </div>
                  {groupOrderView.myReceipt.tip > 0 && (
                    <div className="flex justify-between text-xs text-gray-600">
                      <span>Tip share</span>
                      <span>{formatCurrency(groupOrderView.myReceipt.tip)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-orange-200 pt-2 font-bold text-gray-900">
                    <span>Your Total</span>
                    <span>{formatCurrency(groupOrderView.myReceipt.total)}</span>
                  </div>
                  {groupOrderView.myReceipt.transactionId && (
                    <p className="pt-1 font-mono text-[11px] text-gray-500">
                      Ref: {groupOrderView.myReceipt.transactionId}
                    </p>
                  )}
                </div>
              ) : null}
            </Card>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card className="p-4">
              <p className="text-xs font-medium text-gray-400 uppercase mb-2 flex items-center gap-1">
                <MapPin className="h-3 w-3" /> Delivery Address
              </p>
              {order.deliveryAddress.street ? (
                <>
                  <p className="text-sm text-gray-800">
                    {order.deliveryAddress.street}
                    {order.deliveryAddress.apartment &&
                      `, ${order.deliveryAddress.apartment}`}
                  </p>
                  <p className="text-sm text-gray-600">
                    {order.deliveryAddress.area}, {order.deliveryAddress.district}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-gray-800">
                    {order.deliveryAddress.area}, {order.deliveryAddress.district}
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    Full street address is private to the host.
                  </p>
                </>
              )}
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium text-gray-400 uppercase mb-2 flex items-center gap-1">
                <CreditCard className="h-3 w-3" /> Payment
              </p>
              {order.paymentMethod === 'cash_on_delivery' ? (
                <p className="text-sm text-gray-800 flex items-center gap-2">
                  <Banknote className="h-4 w-4 text-orange-500" />
                  Cash on Delivery
                </p>
              ) : (
                <p className="text-sm text-gray-800 capitalize flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-primary" />
                  {order.paymentMethod.replace(/_/g, ' ')}
                </p>
              )}
              <div className="mt-2 flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500">Status:</p>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
                      order.paymentStatus === 'paid'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
                    )}
                  >
                    {order.paymentStatus === 'paid' && (
                      <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                    )}
                    {order.paymentMethod === 'cash_on_delivery' &&
                    order.paymentStatus === 'pending'
                      ? 'Pay on delivery'
                      : order.paymentStatus.toUpperCase()}
                  </span>
                </div>
                {isOrderHost &&
                  order.paymentStatus === 'pending' &&
                  order.paymentMethod !== 'cash_on_delivery' &&
                  order.status !== 'cancelled' && (
                    <Button
                      size="sm"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs shadow-sm"
                      onClick={() => setShowPaymentModal(true)}
                    >
                      Pay Now
                    </Button>
                  )}
              </div>
              {order.transactionId && (
                <p className="mt-2 font-mono text-[11px] text-gray-500">
                  Ref: {order.transactionId}
                </p>
              )}
            </Card>
          </div>

          {order.statusHistory && order.statusHistory.length > 0 && (
            <Card className="p-5">
              <h3 className="text-sm font-medium text-gray-500 mb-3 flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> Status History
              </h3>
              <div className="space-y-2">
                {order.statusHistory.map(
                  (entry: StatusHistoryEntry, idx: number) => (
                    <div key={idx} className="flex items-center gap-3 text-sm">
                      <span className="text-gray-400 text-xs w-28 flex-shrink-0">
                        {formatDateTime(entry.timestamp)}
                      </span>
                      <span className="font-medium text-gray-700 capitalize">
                        {entry.status.replace('_', ' ')}
                      </span>
                      {entry.note && (
                        <span className="text-gray-500 text-xs">
                          – {entry.note}
                        </span>
                      )}
                    </div>
                  ),
                )}
              </div>
            </Card>
          )}

          {order.specialInstructions && (
            <Card className="p-4">
              <p className="text-xs font-medium text-gray-400 uppercase mb-1">
                Special Instructions
              </p>
              <p className="text-sm text-gray-700">
                {order.specialInstructions}
              </p>
            </Card>
          )}
        </div>

        {/* COD cash reminder when rider is on the way */}
        {order.status === 'picked_up' &&
          order.paymentMethod === 'cash_on_delivery' && (
            <Card className="p-4 border-amber-200 bg-amber-50/60 flex items-start gap-3">
              <Banknote className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-amber-800">
                  Cash payment reminder
                </p>
                <p className="text-sm text-amber-700 mt-0.5">
                  Please have <strong>৳{order.total.toFixed(2)}</strong> in cash
                  ready for your rider.
                </p>
              </div>
            </Card>
          )}

        {/* ── Restaurant Review Section (Host only for group orders) ── */}
        {isOrderHost && order.status === 'delivered' && (reviewSubmitted || existingReview) && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <Card className="p-5 border-emerald-100 bg-emerald-50/40">
              <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />{' '}
                Your restaurant review
              </h3>
              <div className="flex items-center gap-3 mb-2">
                <span className="text-sm font-medium text-gray-600">
                  {restaurantName}
                </span>
                <StarRating
                  value={reviewStars}
                  size="sm"
                  disabled
                />
              </div>
              {reviewTitle && (
                <p className="text-sm font-medium text-gray-800 mb-1">
                  {reviewTitle}
                </p>
              )}
              <p className="text-sm text-gray-600 italic">
                &ldquo;{reviewComment}&rdquo;
              </p>
            </Card>
          </motion.div>
        )}

        {isOrderHost && order.status === 'delivered' && !reviewSubmitted && !existingReview && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <Card className="p-5 border-orange-100">
              <h3 className="text-sm font-semibold text-gray-700 mb-1 flex items-center gap-2">
                <UtensilsCrossed className="h-4 w-4 text-orange-400" />{' '}
                Rate your meal
              </h3>
              <p className="text-xs text-gray-500 mb-4">
                How was your experience at{' '}
                <span className="font-medium">{restaurantName}</span>?
              </p>

              <div className="mb-4">
                <p className="text-xs font-medium text-gray-500 mb-1.5">
                  Overall rating
                </p>
                <StarRating
                  value={reviewStars}
                  onChange={setReviewStars}
                  hoverValue={reviewHover}
                  onHover={setReviewHover}
                  size="lg"
                />
                {reviewStars > 0 && (
                  <p className="text-xs text-gray-400 mt-1">
                    {reviewStars === 1
                      ? 'Poor'
                      : reviewStars === 2
                        ? 'Fair'
                        : reviewStars === 3
                          ? 'Good'
                          : reviewStars === 4
                            ? 'Very Good'
                            : 'Excellent'}
                  </p>
                )}
              </div>

              <div className="mb-3">
                <label className="text-xs font-medium text-gray-500 mb-1 block">
                  Review title (optional)
                </label>
                <input
                  type="text"
                  placeholder="Summarize your experience"
                  value={reviewTitle}
                  onChange={(e) => setReviewTitle(e.target.value)}
                  maxLength={100}
                  className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-400 transition-colors"
                />
              </div>

              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 mb-1 block">
                  Your review <span className="text-red-500">*</span>
                </label>
                <Textarea
                  placeholder="Tell us about your experience — what did you like or how can we improve?"
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  className="text-sm resize-none min-h-[80px]"
                  rows={3}
                />
                <p className="text-xs text-gray-400 mt-1 text-right">
                  {reviewComment.length}/1000
                </p>
              </div>

              <Button
                size="sm"
                loading={reviewSubmitting}
                loadingText="Submitting..."
                disabled={reviewStars === 0 || !reviewComment.trim()}
                onClick={handleReviewSubmit}
                className="bg-orange-500 hover:bg-orange-600 w-full sm:w-auto"
              >
                Submit Review
              </Button>
            </Card>
          </motion.div>
        )}

        {/* ── Driver Rating Section (Host only for group orders) ── */}
        {isOrderHost && order.status === 'delivered' && (ratingSubmitted || existingDriverRating) && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <Card className="p-5 border-emerald-100 bg-emerald-50/40">
              <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />{' '}
                Your rider rating
              </h3>
              <div className="flex items-center gap-3 mb-2">
                <StarRating
                  value={ratingStars}
                  size="sm"
                  disabled
                />
              </div>
              {ratingComment && (
                <p className="text-sm text-gray-600 italic">
                  &ldquo;{ratingComment}&rdquo;
                </p>
              )}
            </Card>
          </motion.div>
        )}

        {isOrderHost && order.status === 'delivered' && !ratingSubmitted && !existingDriverRating && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <Card className="p-5 border-orange-100">
              <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                <Bike className="h-4 w-4 text-orange-400" /> Rate your delivery
                rider
              </h3>
              <div className="mb-3">
                <StarRating
                  value={ratingStars}
                  onChange={setRatingStars}
                  hoverValue={ratingHover}
                  onHover={setRatingHover}
                  size="lg"
                />
              </div>
              <Textarea
                placeholder="Leave a comment (optional)"
                value={ratingComment}
                onChange={(e) => setRatingComment(e.target.value)}
                className="mb-3 text-sm resize-none"
                rows={2}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  loading={ratingSubmitting}
                  loadingText="Submitting..."
                  disabled={ratingStars === 0}
                  onClick={handleRatingSubmit}
                  className="bg-orange-500 hover:bg-orange-600"
                >
                  Submit Rating
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRatingSubmitted(true)}
                >
                  Skip
                </Button>
              </div>
            </Card>
          </motion.div>
        )}
      </motion.div>

      {showPaymentModal && order && (
        <LocalPaymentGatewayModal
          open={showPaymentModal}
          onOpenChange={setShowPaymentModal}
          order={order}
          defaultMethod={
            order.paymentMethod?.toLowerCase().includes('nagad')
              ? 'nagad'
              : order.paymentMethod?.toLowerCase().includes('rocket')
                ? 'rocket'
                : order.paymentMethod?.toLowerCase().includes('upay')
                  ? 'upay'
                  : order.paymentMethod?.toLowerCase().includes('card')
                    ? 'card'
                    : 'bkash'
          }
          onSuccess={(transactionId, updatedOrder) => {
            setOrder((prev) =>
              prev
                ? {
                    ...prev,
                    ...updatedOrder,
                    paymentStatus: 'paid',
                    transactionId,
                  }
                : prev,
            );
          }}
        />
      )}
    </div>
  );
};

export default OrderDetailsPage;

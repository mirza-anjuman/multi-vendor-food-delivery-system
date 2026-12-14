import { Button } from '@/components/ui/button';
import { FoodImage } from '@/components/ui/FoodImage';
import {
  PageHeader,
  SectionCard,
  StatusBadge,
  VendorEmptyState,
} from '@/components/vendor';
import { DeliveryMap, LiveStageStrip, OrderChat } from '@/components/orders';
import { useConfirm } from '@/contexts/ConfirmContext';
import { useSocketContext } from '@/contexts/SocketContext';
import { toast } from '@/lib/toast';
import vendorService from '@/services/vendorService';
import type { VendorOrder } from '@/types/vendor';
import { cn } from '@/utils/cn';
import { formatCurrency, formatDateTime } from '@/utils/format';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Clock,
  Loader2,
  MapPin,
  Package,
  Phone,
  User,
  Wallet,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

const STATUS_FLOW = [
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'picked_up',
  'delivered',
];

const NEXT_STATUS: Record<string, string> = {
  pending: 'confirmed',
  confirmed: 'preparing',
  preparing: 'ready',
  ready: 'picked_up',
  picked_up: 'delivered',
};

const VendorOrderDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { socket, joinOrderRoom, leaveOrderRoom, orderLocations, orderStages, orderEtas } =
    useSocketContext();
  const [order, setOrder] = useState<VendorOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);

  const reload = React.useCallback(async () => {
    if (!id) return;
    const res = await vendorService.getOrder(id);
    if (res.success && res.data) setOrder(res.data.order);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const load = async () => {
      await reload();
      setLoading(false);
    };
    load();
  }, [id, reload]);

  // Join the order room + refresh on live status/stage/rider changes.
  useEffect(() => {
    if (!id || !socket) return;
    joinOrderRoom(id);
    const onChange = (data: { _id: string }) => {
      if (data._id === id) reload();
    };
    socket.on('orderStatusUpdate', onChange);
    socket.on('order:riderAssigned', onChange);
    return () => {
      socket.off('orderStatusUpdate', onChange);
      socket.off('order:riderAssigned', onChange);
      leaveOrderRoom(id);
    };
  }, [id, socket, joinOrderRoom, leaveOrderRoom, reload]);

  const handleStatusUpdate = async (newStatus: string) => {
    if (!id) return;
    setUpdating(true);
    const res = await vendorService.updateOrderStatus(id, newStatus);
    if (res.success && res.data) {
      setOrder(res.data.order);
      toast.success('Success', {
        description: `Order ${newStatus.replace(/_/g, ' ')}`,
      });
    } else {
      toast.error('Error', {
        description: res.message,
      });
    }
    setUpdating(false);
  };

  const handleCancel = async () => {
    if (!id) return;
    const ok = await confirm({
      title: 'Cancel order',
      description: 'Are you sure you want to cancel this order?',
      confirmLabel: 'Cancel order',
      variant: 'destructive',
    });
    if (!ok) return;
    setUpdating(true);
    const res = await vendorService.updateOrderStatus(id, 'cancelled');
    if (res.success && res.data) {
      setOrder(res.data.order);
      toast.success('Order cancelled');
    } else {
      toast.error('Error', {
        description: res.message,
      });
    }
    setUpdating(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!order) {
    return (
      <VendorEmptyState
        icon={Package}
        variant="error"
        title="Order not found"
        description="We couldn't find this order. It may have been removed or the link is invalid."
        action={{ label: 'Back to orders', onClick: () => navigate(-1) }}
      />
    );
  }

  const customerName =
    typeof order.customerId === 'object'
      ? `${order.customerId.firstName} ${order.customerId.lastName}`.trim()
      : order.customer?.name || '—';

  const customerPhone =
    typeof order.customerId === 'object'
      ? order.customerId.phoneNumber
      : order.customer?.phone;

  const currentIdx = STATUS_FLOW.indexOf(order.status);

  const nextLabel = NEXT_STATUS[order.status]
    ? NEXT_STATUS[order.status]
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase())
    : '';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <button
              onClick={() => navigate(-1)}
              className="-ml-1 inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted"
              aria-label="Go back"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            Order #{order.orderNumber}
          </span>
        }
        subtitle={
          <>
            <StatusBadge status={order.status} size="sm" />
            {order.groupCartId && (
              <StatusBadge status="group_order" size="sm" />
            )}
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Clock className="h-3.5 w-3.5" />
              {formatDateTime(order.createdAt)}
            </span>
          </>
        }
        actions={
          <>
            {NEXT_STATUS[order.status] && (
              <Button
                variant="brand"
                onClick={() => handleStatusUpdate(NEXT_STATUS[order.status])}
                disabled={updating}
                loading={updating}
              >
                Mark as {nextLabel}
              </Button>
            )}
            {order.status !== 'cancelled' && order.status !== 'delivered' && (
              <Button
                variant="outline"
                onClick={handleCancel}
                disabled={updating}
                loading={updating}
                className="text-destructive hover:bg-destructive/10"
              >
                Cancel Order
              </Button>
            )}
          </>
        }
      />

      {/* Status Timeline */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <SectionCard title="Order Progress">
          {order.status === 'cancelled' ? (
            <div className="flex items-center gap-2 text-destructive">
              <div className="h-3 w-3 rounded-full bg-destructive" />
              <span className="font-medium">Order Cancelled</span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {STATUS_FLOW.map((s, idx) => (
                <React.Fragment key={s}>
                  <div className="flex flex-col items-center">
                    <div
                      className={cn(
                        'flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold',
                        idx <= currentIdx
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {idx + 1}
                    </div>
                    <span
                      className={cn(
                        'mt-1 whitespace-nowrap text-xs capitalize',
                        idx <= currentIdx
                          ? 'text-primary'
                          : 'text-muted-foreground',
                      )}
                    >
                      {s.replace(/_/g, ' ')}
                    </span>
                  </div>
                  {idx < STATUS_FLOW.length - 1 && (
                    <div
                      className={cn(
                        'h-0.5 flex-1',
                        idx < currentIdx ? 'bg-primary' : 'bg-border',
                      )}
                    />
                  )}
                </React.Fragment>
              ))}
            </div>
          )}
        </SectionCard>
      </motion.div>

      {/* Live tracking — rider position, stage + ETA once the order is active */}
      {['confirmed', 'preparing', 'ready', 'picked_up'].includes(order.status) && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
        >
          <SectionCard title="Live tracking" icon={<MapPin className="h-5 w-5" />}>
            {(orderStages[order._id] ?? order.deliveryStage) ? (
              <div className="mb-4">
                <LiveStageStrip
                  stage={orderStages[order._id] ?? order.deliveryStage}
                />
              </div>
            ) : (
              <p className="mb-4 text-sm text-muted-foreground">
                Waiting for a rider to be assigned…
              </p>
            )}
            <DeliveryMap
              className="h-56"
              customer={
                order.deliveryAddress?.coordinates
                  ? {
                      lat: order.deliveryAddress.coordinates.latitude,
                      lng: order.deliveryAddress.coordinates.longitude,
                    }
                  : null
              }
              driver={
                orderLocations[order._id]
                  ? {
                      lat: orderLocations[order._id].latitude,
                      lng: orderLocations[order._id].longitude,
                    }
                  : null
              }
              driverHeading={orderLocations[order._id]?.heading ?? null}
              eta={orderEtas[order._id] ?? order.etaMinutes ?? null}
            />
          </SectionCard>
        </motion.div>
      )}

      {/* Chat with the customer */}
      {order.status !== 'cancelled' && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.07 }}
        >
          <SectionCard title="Message customer" icon={<User className="h-5 w-5" />}>
            <OrderChat
              orderId={order._id}
              channel="customer_vendor"
              peerLabel={customerName || 'Customer'}
              className="border-0"
            />
          </SectionCard>
        </motion.div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Order Items */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="lg:col-span-2"
        >
          <SectionCard
            title={order.groupCartId ? 'Group Order Packing List' : 'Order Items'}
            icon={<Package className="h-5 w-5" />}
          >
            {order.groupCartId && order.items?.some((it) => it.addedBy?.name) ? (
              <div className="space-y-4">
                {Array.from(
                  order.items.reduce((acc, item) => {
                    const person = item.addedBy?.name || 'Host';
                    const list = acc.get(person) || [];
                    list.push(item);
                    acc.set(person, list);
                    return acc;
                  }, new Map<string, typeof order.items>()),
                ).map(([personName, personItems]) => {
                  const personQty = personItems.reduce((s, i) => s + i.quantity, 0);
                  return (
                  <div
                    key={personName}
                    className="rounded-xl border border-orange-200/80 bg-orange-50/30 p-3"
                  >
                    <p className="mb-2 text-xs font-bold uppercase tracking-wide text-orange-700">
                      Bag for {personName} ({personQty} {personQty === 1 ? 'item' : 'items'})
                    </p>
                    <div className="divide-y divide-border/70">
                      {personItems.map((item, idx) => {
                        const itemName = item.menuItem?.name || item.name || 'Item';
                        return (
                          <div key={idx} className="flex items-center gap-3 py-2.5 first:pt-1 last:pb-1">
                            <FoodImage
                              name={itemName}
                              src={item.image}
                              aspectRatio="1/1"
                              className="h-10 w-10 shrink-0 rounded-lg"
                              imgClassName="h-10 w-10 rounded-lg object-cover"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-foreground text-sm">
                                <span className="text-primary font-semibold mr-1.5">{item.quantity}×</span>
                                {itemName}
                              </p>
                              {item.specialInstructions && (
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  Note: {item.specialInstructions}
                                </p>
                              )}
                            </div>
                            <p className="font-medium text-foreground text-sm">
                              {formatCurrency(item.itemTotal ?? item.price * item.quantity)}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {order.items?.map((item, idx) => {
                  const itemName = item.menuItem?.name || item.name || 'Item';
                  return (
                    <div key={idx} className="flex items-center gap-4 py-3">
                      <FoodImage
                        name={itemName}
                        src={item.image}
                        aspectRatio="1/1"
                        className="h-12 w-12 shrink-0 rounded-lg"
                        imgClassName="h-12 w-12 rounded-lg object-cover"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-foreground">
                          <span className="text-primary font-semibold mr-1.5">{item.quantity}×</span>
                          {itemName}
                        </p>
                        {item.specialInstructions && (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Note: {item.specialInstructions}
                          </p>
                        )}
                      </div>
                      <p className="font-medium text-foreground">
                        {formatCurrency(item.price * item.quantity)}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
              <div className="flex justify-between text-muted-foreground">
                <span>Subtotal</span>
                <span>{formatCurrency(order.subtotal || order.total)}</span>
              </div>
              {order.deliveryFee != null && (
                <div className="flex justify-between items-center text-muted-foreground">
                  <span className="flex items-center gap-1.5 flex-wrap">
                    <span>Delivery Fee</span>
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
                  <div className="flex items-center gap-1.5 font-medium">
                    {order.deliveryFeeDiscount != null && order.deliveryFeeDiscount > 0 && (
                      <span className="line-through text-xs text-muted-foreground">
                        {formatCurrency(order.deliveryFeeOriginal ?? order.deliveryFee)}
                      </span>
                    )}
                    <span className={order.deliveryFee === 0 ? "text-emerald-600 font-semibold" : ""}>
                      {order.deliveryFee === 0 ? "FREE" : formatCurrency(order.deliveryFee)}
                    </span>
                  </div>
                </div>
              )}
              {order.discount != null && order.discount > 0 && (
                <div className="flex justify-between text-emerald-600">
                  <span>Discount</span>
                  <span>-{formatCurrency(order.discount)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-border pt-2 text-base font-semibold text-foreground">
                <span>Total</span>
                <span>{formatCurrency(order.total)}</span>
              </div>
            </div>
          </SectionCard>
        </motion.div>

        {/* Customer Info */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="space-y-4"
        >
          <SectionCard title="Customer" icon={<User className="h-5 w-5" />}>
            <div className="space-y-3 text-sm">
              <div className="flex items-center gap-3">
                <User className="h-4 w-4 text-muted-foreground" />
                <span className="text-foreground">{customerName || '—'}</span>
              </div>
              {customerPhone && (
                <div className="flex items-center gap-3">
                  <Phone className="h-4 w-4 text-muted-foreground" />
                  <span className="text-foreground">{customerPhone}</span>
                </div>
              )}
            </div>
          </SectionCard>

          {order.deliveryAddress && (
            <SectionCard
              title="Delivery Address"
              icon={<MapPin className="h-5 w-5" />}
            >
              <div className="flex items-start gap-3 text-sm text-foreground">
                <MapPin className="mt-0.5 h-4 w-4 text-muted-foreground" />
                <div>
                  <p>{order.deliveryAddress.street}</p>
                  <p>
                    {order.deliveryAddress.area},{' '}
                    {order.deliveryAddress.district}
                  </p>
                  {order.deliveryAddress.instructions && (
                    <p className="mt-1 text-muted-foreground">
                      Note: {order.deliveryAddress.instructions}
                    </p>
                  )}
                </div>
              </div>
            </SectionCard>
          )}

          {order.paymentMethod && (
            <SectionCard
              title="Payment"
              icon={<Wallet className="h-5 w-5" />}
            >
              {order.paymentMethod === 'cash_on_delivery' ? (
                <StatusBadge label="Cash on Delivery" tone="warning" />
              ) : (
                <p className="text-sm capitalize text-foreground">
                  {order.paymentMethod.replace(/_/g, ' ')}
                </p>
              )}
            </SectionCard>
          )}
        </motion.div>
      </div>
    </div>
  );
};

export default VendorOrderDetailPage;

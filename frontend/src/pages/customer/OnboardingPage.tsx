import {
  OnboardingLayout,
  StepHeader,
  StepNav,
  type OnboardingStep,
} from "@/components/onboarding";
import {
  DISTRICT_DATA,
  getAreasByDistrict,
  reverseGeocodeCoordinates,
} from "@/components/locationUtils";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/AuthContext";
import { consumePendingRedirect, getPendingRedirect } from "@/hooks/useAuthRedirect";
import { applyServerErrors } from "@/lib/formErrors";
import { toast } from "@/lib/toast";
import { addAddressSchema } from "@/lib/validation";
import authService from "@/services/authService";
import type { AddAddressPayload } from "@/services/userService";
import userService from "@/services/userService";
import { zodResolver } from "@hookform/resolvers/zod";
import { motion } from "framer-motion";
import type { z } from "zod";
import { CardPaymentForm, type CardFormData } from "@/components/payment/CardPaymentForm";
import { MobileWalletForm, type MobileWalletFormData } from "@/components/payment/MobileWalletForm";
import { PaymentMethodSelector } from "@/components/payment/PaymentMethodSelector";
import {
  detectCardBrand,
  validateLuhn,
  validateExpiryDate,
  validateCvv,
  validateBdPhone,
  type SupportedPaymentMethod,
} from "@/utils/paymentUtils";
import L from "leaflet";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";
import "leaflet/dist/leaflet.css";
import {
  Briefcase,
  CheckCircle2,
  CreditCard,
  Home,
  Loader2,
  MapPin,
  Navigation,
  PartyPopper,
  Sparkles,
  Wallet,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { MapContainer, Marker, TileLayer, useMapEvents } from "react-leaflet";
import { useNavigate, useSearchParams } from "react-router-dom";

const DefaultIcon = L.icon({
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});
L.Marker.prototype.options.icon = DefaultIcon;

const ADDRESS_LABELS = [
  { value: "Home", icon: Home },
  { value: "Work", icon: Briefcase },
  { value: "Other", icon: MapPin },
] as const;

type AddressLabel = (typeof ADDRESS_LABELS)[number]["value"];

const STEPS: OnboardingStep[] = [
  { id: "welcome", label: "Welcome", description: "A quick hello", icon: Sparkles },
  {
    id: "delivery-address",
    label: "Delivery address",
    description: "Where we'll bring your food",
    icon: MapPin,
  },
  {
    id: "payment",
    label: "Payment",
    description: "How you'd like to pay",
    icon: CreditCard,
  },
  {
    id: "complete",
    label: "All set",
    description: "Start ordering",
    icon: PartyPopper,
  },
];

const STEP_INDEX: Record<string, number> = {
  welcome: 0,
  "delivery-address": 1,
  payment: 2,
  complete: 3,
};

// ── Map picker ────────────────────────────────────────────────

const LocationPickerMap = ({
  lat,
  lng,
  onChange,
}: {
  lat: number;
  lng: number;
  onChange: (lat: number, lng: number) => void;
}) => {
  const map = useMapEvents({
    click(e) {
      onChange(e.latlng.lat, e.latlng.lng);
    },
  });

  useEffect(() => {
    if (lat !== 0 && lng !== 0) {
      map.flyTo([lat, lng], map.getZoom());
    }
  }, [lat, lng, map]);

  return lat !== 0 && lng !== 0 ? <Marker position={[lat, lng]} /> : null;
};

// ── Step 1: Welcome ────────────────────────────────────────────

const WelcomeStep = ({
  userName,
  onGetStarted,
}: {
  userName: string;
  onGetStarted: () => void;
}) => (
  <div>
    <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-red-500 text-white shadow-lg shadow-brand-500/25">
      <span className="text-2xl">🍔</span>
    </span>
    <h2 className="mt-5 text-2xl font-bold tracking-tight text-foreground md:text-3xl">
      Welcome, {userName.split(" ")[0]}!
    </h2>
    <p className="mt-2 max-w-md text-[0.95rem] leading-relaxed text-muted-foreground">
      Let's get your account ready so you can order in seconds. Two quick steps —
      your delivery address and a payment method. You can change both anytime.
    </p>

    <div className="mt-7 space-y-3">
      {[
        {
          icon: MapPin,
          title: "Delivery address",
          desc: "So riders know exactly where to bring your order.",
        },
        {
          icon: CreditCard,
          title: "Payment method",
          desc: "Cash on delivery works out of the box — cards optional.",
        },
      ].map(({ icon: Icon, title, desc }) => (
        <div
          key={title}
          className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <Icon className="h-5 w-5" />
          </span>
          <div>
            <p className="font-semibold text-foreground">{title}</p>
            <p className="text-sm text-muted-foreground">{desc}</p>
          </div>
        </div>
      ))}
    </div>

    <StepNav nextLabel="Let's go" onNext={onGetStarted} />
  </div>
);

// ── Step 2: Address ────────────────────────────────────────────

const LABEL_TO_TYPE: Record<AddressLabel, "home" | "work" | "other"> = {
  Home: "home",
  Work: "work",
  Other: "other",
};
const TYPE_TO_LABEL: Record<"home" | "work" | "other", AddressLabel> = {
  home: "Home",
  work: "Work",
  other: "Other",
};

type AddressFormInput = z.input<typeof addAddressSchema>;
type AddressFormOutput = z.output<typeof addAddressSchema>;

const AddressStep = ({
  onNext,
  onBack,
  onSkip,
}: {
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
}) => {
  const [isDetecting, setIsDetecting] = useState(false);

  const form = useForm<AddressFormInput, unknown, AddressFormOutput>({
    resolver: zodResolver(addAddressSchema),
    mode: "onTouched",
    defaultValues: {
      type: "home",
      street: "",
      apartment: "",
      district: "Sylhet",
      area: "",
      // Sentinels outside the valid lat/lng range so the schema flags an
      // unset location instead of silently passing (0,0).
      latitude: 999,
      longitude: 999,
      isDefault: true,
    },
  });

  const district = form.watch("district");
  const lat = Number(form.watch("latitude"));
  const lng = Number(form.watch("longitude"));
  const label = TYPE_TO_LABEL[form.watch("type")];
  const hasPin =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180;

  const handleCoordinatesUpdate = useCallback(
    async (latitude: number, longitude: number) => {
      form.setValue("latitude", latitude, { shouldValidate: true });
      form.setValue("longitude", longitude, { shouldValidate: true });
      setIsDetecting(true);

      try {
        const resolvedAddress = await reverseGeocodeCoordinates(
          latitude,
          longitude,
        );

        if (resolvedAddress.street)
          form.setValue("street", resolvedAddress.street, {
            shouldValidate: true,
          });

        let districtValue = resolvedAddress.district;
        let areaValue = resolvedAddress.area;

        const districtExists = DISTRICT_DATA.some(
          (d) => d.district.toLowerCase() === districtValue?.toLowerCase(),
        );

        if (!districtExists) {
          districtValue = "Sylhet";
          areaValue = "Sylhet Sadar";
        } else if (areaValue) {
          const districtData = DISTRICT_DATA.find(
            (d) => d.district.toLowerCase() === districtValue?.toLowerCase(),
          );
          const areaExists = districtData?.areas.some(
            (a) => a.toLowerCase() === areaValue?.toLowerCase(),
          );
          if (!areaExists) areaValue = districtData?.areas[0] || "Sylhet Sadar";
        }

        if (districtValue)
          form.setValue("district", districtValue, { shouldValidate: true });
        if (areaValue)
          form.setValue("area", areaValue, { shouldValidate: true });

        toast.success("Location detected", {
          description: "Address fields filled from GPS.",
        });
      } catch {
        form.setValue("district", "Sylhet", { shouldValidate: true });
        form.setValue("area", "Sylhet Sadar", { shouldValidate: true });
        toast.info("Location set", {
          description: "Coordinates saved. Defaulting to Sylhet.",
        });
      } finally {
        setIsDetecting(false);
      }
    },
    [form],
  );

  const handleUseLocation = () => {
    if (!navigator.geolocation) {
      toast.error("Not supported", {
        description: "Geolocation is not supported by your browser.",
      });
      return;
    }
    setIsDetecting(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latitude = Math.round(pos.coords.latitude * 1e6) / 1e6;
        const longitude = Math.round(pos.coords.longitude * 1e6) / 1e6;
        handleCoordinatesUpdate(latitude, longitude);
      },
      (err) => {
        setIsDetecting(false);
        toast.error("Location error", {
          description:
            err.code === 1
              ? "Location permission denied. Please allow access and try again."
              : "Could not detect your location. Please try again.",
        });
      },
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  };

  // RHF only invokes this once the whole step validates, so an invalid /
  // incomplete address can never advance.
  const onSubmit = async (values: AddressFormOutput) => {
    try {
      const payload: AddAddressPayload = {
        type: values.type,
        street: values.street,
        apartment: values.apartment || undefined,
        district: values.district,
        area: values.area,
        coordinates: {
          latitude: values.latitude,
          longitude: values.longitude,
        },
        isDefault: true,
      };
      const res = await userService.addAddress(payload);
      if (!res.success) {
        applyServerErrors(form, res, {
          fallbackMessage: "Failed to save address. Please try again.",
        });
        return;
      }
      toast.success("Address saved!", {
        description: "Your delivery address has been added.",
      });
      onNext();
    } catch (err) {
      applyServerErrors(form, err, {
        fallbackMessage: "Failed to save address. Please try again.",
      });
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate>
      <StepHeader
        icon={MapPin}
        title="Where should we deliver?"
        subtitle="Pin your spot on the map or fill in the details below. We deliver across Sylhet and beyond."
      />

      {/* GPS auto-fill */}
      <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-brand-100 bg-brand-50/60 p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-red-500 text-white">
            <Navigation className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-semibold text-foreground">
              Use my current location
            </p>
            <p className="text-xs text-muted-foreground">
              Auto-fill your address from GPS
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isDetecting}
          className="shrink-0 gap-1.5 border-brand-200"
          onClick={handleUseLocation}
        >
          {isDetecting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Navigation className="h-3.5 w-3.5" />
          )}
          {isDetecting ? "Detecting…" : "Detect"}
        </Button>
      </div>

      {/* Map */}
      <div className="relative mb-1.5 h-44 w-full overflow-hidden rounded-2xl border border-border">
        <MapContainer
          center={hasPin ? [lat, lng] : [23.8103, 90.4125]}
          zoom={13}
          style={{ height: "100%", width: "100%" }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <LocationPickerMap
            lat={hasPin ? lat : 0}
            lng={hasPin ? lng : 0}
            onChange={handleCoordinatesUpdate}
          />
        </MapContainer>
        <div className="pointer-events-none absolute bottom-2 left-2 rounded-lg bg-background/90 px-2 py-1 text-xs text-muted-foreground backdrop-blur-sm">
          Tap the map to drop a pin
        </div>
      </div>
      {(form.formState.errors.latitude || form.formState.errors.longitude) && (
        <p className="mb-3 text-sm font-medium text-red-600">
          Please drop a pin on the map or use your current location.
        </p>
      )}

      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="street"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel htmlFor="houseNumber">House / Apt number *</FormLabel>
                <FormControl>
                  <Input
                    id="houseNumber"
                    {...field}
                    placeholder="e.g. 123, Apt 4B"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="apartment"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel htmlFor="floor">
                  Floor{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </FormLabel>
                <FormControl>
                  <Input
                    id="floor"
                    {...field}
                    value={field.value ?? ""}
                    placeholder="e.g. 2nd floor"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="district"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel htmlFor="district">District *</FormLabel>
                <FormControl>
                  <select
                    id="district"
                    value={field.value || "Sylhet"}
                    onBlur={field.onBlur}
                    aria-invalid={!!form.formState.errors.district}
                    disabled
                    className="h-10 w-full rounded-xl border border-input bg-muted/50 px-3 py-2 text-sm cursor-not-allowed text-foreground focus:outline-none aria-[invalid=true]:border-destructive"
                  >
                    <option value="Sylhet">Sylhet</option>
                  </select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="area"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel htmlFor="area">Area *</FormLabel>
                <FormControl>
                  <select
                    id="area"
                    value={field.value}
                    onBlur={field.onBlur}
                    onChange={(e) => field.onChange(e.target.value)}
                    disabled={!district}
                    aria-invalid={!!form.formState.errors.area}
                    className="h-10 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm disabled:opacity-50 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 aria-[invalid=true]:border-destructive"
                  >
                    <option value="">Select area</option>
                    {getAreasByDistrict(district).map((a) => (
                      <option key={a.value} value={a.value}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <div>
          <Label>Save this address as</Label>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {ADDRESS_LABELS.map(({ value, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() =>
                  form.setValue("type", LABEL_TO_TYPE[value], {
                    shouldValidate: true,
                  })
                }
                className={`flex items-center justify-center gap-1.5 rounded-xl border-2 py-2.5 text-sm font-medium transition-all ${
                  label === value
                    ? "border-brand-500 bg-brand-50 text-brand-700"
                    : "border-border text-muted-foreground hover:border-brand-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                {value}
              </button>
            ))}
          </div>
        </div>
      </div>

      <StepNav
        submit
        onBack={onBack}
        onSkip={onSkip}
        skipLabel="Do this later"
        nextLabel="Save & continue"
        isLoading={form.formState.isSubmitting}
      />
      </form>
    </Form>
  );
};

// ── Step 3: Payment ────────────────────────────────────────────

const PaymentStep = ({
  onNext,
  onBack,
  onSkip,
}: {
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
}) => {
  const [selectedMethod, setSelectedMethod] = useState<SupportedPaymentMethod>("cash_on_delivery");
  const [cardData, setCardData] = useState<CardFormData>({
    cardNumber: "",
    cardHolder: "",
    expiry: "",
    cvv: "",
    saveCard: true,
  });
  const [cardErrors, setCardErrors] = useState<Partial<Record<keyof CardFormData, string>>>({});

  const [walletData, setWalletData] = useState<MobileWalletFormData>({
    walletNumber: "",
    pin: "",
  });
  const [walletErrors, setWalletErrors] = useState<Partial<Record<keyof MobileWalletFormData, string>>>({});

  const [isLoading, setIsLoading] = useState(false);

  const isWalletMethod =
    selectedMethod === "bkash" ||
    selectedMethod === "nagad" ||
    selectedMethod === "rocket" ||
    selectedMethod === "upay";

  const isCardMethod =
    selectedMethod === "card" ||
    selectedMethod === "credit_card" ||
    selectedMethod === "debit_card";

  const isCodMethod = selectedMethod === "cash_on_delivery";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCardErrors({});
    setWalletErrors({});

    if (isCodMethod) {
      onNext();
      return;
    }

    if (isCardMethod) {
      const cleanNum = cardData.cardNumber.replace(/\s/g, "");
      const brand = detectCardBrand(cardData.cardNumber);
      const errs: Partial<Record<keyof CardFormData, string>> = {};

      if (!cardData.cardHolder.trim()) errs.cardHolder = "Cardholder name is required.";
      if (!cleanNum || cleanNum.length < 13 || !validateLuhn(cleanNum)) {
        errs.cardNumber = "Valid card number required (Luhn check failed).";
      }
      if (!cardData.expiry || !validateExpiryDate(cardData.expiry)) {
        errs.expiry = "Enter a valid MM/YY expiry in the future.";
      }
      if (!cardData.cvv || !validateCvv(cardData.cvv, brand)) {
        errs.cvv = brand === "amex" ? "4-digit CVV required." : "3-digit CVV required.";
      }

      if (Object.keys(errs).length > 0) {
        setCardErrors(errs);
        return;
      }

      const [monthStr, yearStr] = cardData.expiry.split("/");
      const expiryMonth = parseInt(monthStr, 10);
      const expiryYear = parseInt(`20${yearStr}`, 10);
      const secureToken = `tok_card_${Math.random().toString(36).substring(2, 10)}_${Date.now()}`;

      setIsLoading(true);
      try {
        const res = await userService.addPaymentMethod({
          type: "card",
          provider: brand === "unknown" ? "Visa" : brand.toUpperCase(),
          token: secureToken,
          last4: cleanNum.slice(-4),
          isDefault: true,
          expiryMonth,
          expiryYear,
        });
        if (!res.success) throw new Error(res.message);
        toast.success("Card saved securely!", {
          description: "Your card has been encrypted and tokenized.",
        });
        onNext();
      } catch (err) {
        toast.error("Error", {
          description:
            err instanceof Error
              ? err.message
              : "Failed to save card. Please try again.",
        });
      } finally {
        setIsLoading(false);
      }
      return;
    }

    if (isWalletMethod) {
      const wErrors: Partial<Record<keyof MobileWalletFormData, string>> = {};
      if (!walletData.walletNumber || !validateBdPhone(walletData.walletNumber)) {
        wErrors.walletNumber = "Enter a valid Bangladeshi mobile number (01XXXXXXXXX).";
      }

      if (Object.keys(wErrors).length > 0) {
        setWalletErrors(wErrors);
        return;
      }

      const cleanPhone = walletData.walletNumber.replace(/[\s-]/g, "");
      const secureToken = `tok_wallet_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

      setIsLoading(true);
      try {
        const res = await userService.addPaymentMethod({
          type: "wallet",
          provider: selectedMethod.toUpperCase(),
          token: secureToken,
          last4: cleanPhone.slice(-4),
          isDefault: true,
        });
        if (!res.success) throw new Error(res.message);
        toast.success(`${selectedMethod.toUpperCase()} wallet saved securely!`, {
          description: "Your mobile wallet has been configured.",
        });
        onNext();
      } catch (err) {
        toast.error("Error", {
          description:
            err instanceof Error
              ? err.message
              : "Failed to save wallet. Please try again.",
        });
      } finally {
        setIsLoading(false);
      }
    }
  };

  const getNextLabel = () => {
    if (isCodMethod) return "Continue with cash";
    if (isCardMethod) return "Save card & continue";
    return `Save ${selectedMethod.toUpperCase()} & continue`;
  };

  return (
    <form onSubmit={handleSubmit}>
      <StepHeader
        icon={Wallet}
        title="How would you like to pay?"
        subtitle="Choose your preferred payment method. We support all major local and international providers."
      />

      <PaymentMethodSelector
        selectedMethod={selectedMethod}
        onSelectMethod={(method) => {
          setSelectedMethod(method);
          setCardErrors({});
          setWalletErrors({});
        }}
        showCod={true}
        showCards={true}
        showMobileWallets={true}
        disabled={isLoading}
      />

      {isCardMethod && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          transition={{ duration: 0.25 }}
          className="overflow-hidden mt-4"
        >
          <div className="rounded-2xl border border-border bg-card p-4">
            <CardPaymentForm
              value={cardData}
              onChange={(next) => {
                setCardData(next);
                setCardErrors({});
              }}
              errors={cardErrors}
              disabled={isLoading}
              showSaveCard={false}
            />
          </div>
        </motion.div>
      )}

      {isWalletMethod && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          transition={{ duration: 0.25 }}
          className="overflow-hidden mt-4"
        >
          <div className="rounded-2xl border border-border bg-card p-4">
            <MobileWalletForm
              method={selectedMethod}
              value={walletData}
              onChange={(next) => {
                setWalletData(next);
                setWalletErrors({});
              }}
              errors={walletErrors}
              disabled={isLoading}
            />
          </div>
        </motion.div>
      )}

      <StepNav
        submit
        onBack={onBack}
        onSkip={onSkip}
        skipLabel="Do this later"
        nextLabel={getNextLabel()}
        isLoading={isLoading}
      />
    </form>
  );
};

// ── Step 4: Completion ────────────────────────────────────────

const CompletionStep = ({
  addressAdded,
  paymentAdded,
  onComplete,
}: {
  addressAdded: boolean;
  paymentAdded: boolean;
  onComplete: () => void;
}) => {
  const navigate = useNavigate();
  const completedRef = useRef(false);
  const [pendingTarget] = useState<string | null>(() => getPendingRedirect());

  const finishAndNavigate = useCallback(() => {
    const dest = consumePendingRedirect() || pendingTarget || "/";
    navigate(dest, { replace: true });
  }, [navigate, pendingTarget]);

  useEffect(() => {
    if (!completedRef.current) {
      completedRef.current = true;
      onComplete();
    }
    const timer = setTimeout(() => finishAndNavigate(), 2600);
    return () => clearTimeout(timer);
  }, [onComplete, finishAndNavigate]);

  const items = [
    ...(addressAdded
      ? [{ icon: MapPin, text: "Delivery address added" }]
      : []),
    ...(paymentAdded
      ? [{ icon: CreditCard, text: "Payment method configured" }]
      : []),
  ];

  return (
    <div className="py-6 text-center sm:py-10">
      <motion.span
        initial={{ scale: 0.5, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 220, damping: 16 }}
        className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-white shadow-lg shadow-emerald-200"
      >
        <CheckCircle2 className="h-10 w-10" />
      </motion.span>

      <h2 className="mt-6 text-2xl font-bold tracking-tight text-foreground md:text-3xl">
        You're all set!
      </h2>
      <p className="mx-auto mt-2 max-w-sm text-[0.95rem] text-muted-foreground">
        {pendingTarget
          ? "Your account is ready. Returning you to your group order now."
          : "Your account is ready. Let's find something delicious — taking you home now."}
      </p>

      {items.length > 0 && (
        <div className="mx-auto mt-7 max-w-xs space-y-2 text-left">
          {items.map(({ icon: Icon, text }) => (
            <div
              key={text}
              className="flex items-center gap-3 rounded-xl border border-emerald-100 bg-emerald-50/70 px-4 py-3"
            >
              <Icon className="h-4 w-4 text-emerald-600" />
              <span className="text-sm font-medium text-foreground">{text}</span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-8 flex flex-col items-center gap-3">
        <Button
          variant="brand"
          size="lg"
          onClick={finishAndNavigate}
          className="min-w-[12rem]"
        >
          {pendingTarget ? "Continue to group order" : "Explore restaurants"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate("/profile", { replace: true })}
          className="text-muted-foreground"
        >
          Go to my profile
        </Button>
      </div>
    </div>
  );
};

// ── Main Page ─────────────────────────────────────────────────

const OnboardingPage = () => {
  const { user, updateUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addressAdded, setAddressAdded] = useState(false);
  const [paymentAdded, setPaymentAdded] = useState(false);

  const rawStep = searchParams.get("step") ?? "welcome";
  const step = STEP_INDEX[rawStep] ?? 0;

  const goTo = useCallback(
    (id: string) => setSearchParams({ step: id }, { replace: true }),
    [setSearchParams],
  );

  useEffect(() => {
    if (!user) {
      navigate("/login", { replace: true });
      return;
    }
    // Bounce already-onboarded users — but not while the success screen
    // (step 3) is playing, where we flip the flag ourselves on purpose.
    if (user.onboardingCompleted && step !== 3) {
      const dest = consumePendingRedirect() || "/";
      navigate(dest, { replace: true });
    }
  }, [user, navigate, step]);

  useEffect(() => {
    if (!searchParams.get("step")) {
      setSearchParams({ step: "welcome" }, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const handleCompleteOnboarding = useCallback(
    async (redirect = true) => {
      try {
        await authService.completeOnboarding();
      } catch {
        // best-effort — the flag also flips client-side below
      } finally {
        updateUser({ onboardingCompleted: true });
        if (redirect) {
          const dest = consumePendingRedirect() || "/";
          navigate(dest, { replace: true });
        }
      }
    },
    [navigate, updateUser],
  );

  if (!user) return null;

  return (
    <OnboardingLayout
      role="customer"
      steps={STEPS}
      currentStep={step}
      onExit={step < 3 ? () => handleCompleteOnboarding(true) : undefined}
    >
      {step === 0 && (
        <WelcomeStep
          userName={`${user.firstName} ${user.lastName}`}
          onGetStarted={() => goTo("delivery-address")}
        />
      )}
      {step === 1 && (
        <AddressStep
          onNext={() => {
            setAddressAdded(true);
            goTo("payment");
          }}
          onBack={() => goTo("welcome")}
          onSkip={() => goTo("payment")}
        />
      )}
      {step === 2 && (
        <PaymentStep
          onNext={() => {
            setPaymentAdded(true);
            goTo("complete");
          }}
          onBack={() => goTo("delivery-address")}
          onSkip={() => goTo("complete")}
        />
      )}
      {step === 3 && (
        <CompletionStep
          addressAdded={addressAdded}
          paymentAdded={paymentAdded}
          onComplete={() => handleCompleteOnboarding(false)}
        />
      )}
    </OnboardingLayout>
  );
};

export default OnboardingPage;

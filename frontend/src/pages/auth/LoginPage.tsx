import { zodResolver } from "@hookform/resolvers/zod";
import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router-dom";

import {
  AuthHeading,
  AuthTabs,
  OAuthSection,
  PasswordInput,
  SubmitButton,
} from "@/components/auth";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useBlockingLoader } from "@/contexts/LoadingContext";
import {
  getPostAuthPath,
  resolveRequestedRedirect,
  setPendingRedirect,
  useRedirectIfAuthenticated,
} from "@/hooks/useAuthRedirect";
import { applyServerErrors } from "@/lib/formErrors";
import { toast } from "@/lib/toast";
import { loginSchema, type LoginFormData } from "@/lib/validation";
import authService from "@/services/authService";

const LoginPage: React.FC = () => {
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const { run } = useBlockingLoader();

  useRedirectIfAuthenticated();

  const requestedRedirect = resolveRequestedRedirect(location.search, location.state);

  useEffect(() => {
    if (requestedRedirect) {
      setPendingRedirect(requestedRedirect);
    }
  }, [requestedRedirect]);

  const form = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    mode: "onTouched",
    defaultValues: { emailOrPhone: "", password: "" },
  });

  const onSubmit = async (data: LoginFormData) => {
    setIsLoading(true);
    try {
      const response = await run(
        () => authService.login(data),
        { message: "Signing you in…" }
      );

      if (response.success && response.data) {
        const { accessToken, refreshToken, user } = response.data;
        if (accessToken) localStorage.setItem("accessToken", accessToken);
        if (refreshToken) localStorage.setItem("refreshToken", refreshToken);
        login(user);
        toast.success("Welcome back!", { description: "Redirecting you now…" });
        navigate(getPostAuthPath(user, requestedRedirect), { replace: true });
      } else {
        applyServerErrors(form, response);
      }
    } catch (err) {
      applyServerErrors(form, err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSocialLogin = () => {
    const nextPath = requestedRedirect || "/";
    if (requestedRedirect) setPendingRedirect(requestedRedirect);
    authService.startGoogleAuth(nextPath);
  };

  return (
    <>
      <AuthHeading
        title="Welcome back"
        subtitle="Log in to order, track deliveries and manage your account."
      />

      <AuthTabs active="login" />

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <FormField
            control={form.control}
            name="emailOrPhone"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email or phone</FormLabel>
                <FormControl>
                  <Input
                    type="text"
                    autoComplete="username"
                    placeholder="you@example.com"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <FormLabel>Password</FormLabel>
                  <Link
                    to="/forgot-password"
                    className="text-sm font-medium text-brand-600 transition-colors hover:text-brand-700"
                  >
                    Forgot password?
                  </Link>
                </div>
                <FormControl>
                  <PasswordInput
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <SubmitButton loading={isLoading} loadingText="Logging in…" className="mt-2">
            Log in
          </SubmitButton>
        </form>
      </Form>

      <OAuthSection onProvider={handleSocialLogin} isLoading={isLoading} />

      <p className="mt-6 text-center text-sm text-muted-foreground">
        Don&apos;t have an account?{" "}
        <Link
          to={
            requestedRedirect
              ? `/register?redirect=${encodeURIComponent(requestedRedirect)}`
              : "/register"
          }
          className="font-semibold text-brand-600 transition-colors hover:text-brand-700"
        >
          Sign up
        </Link>
      </p>
    </>
  );
};

export default LoginPage;

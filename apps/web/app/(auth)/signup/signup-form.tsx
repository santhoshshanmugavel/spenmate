"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { signUpSchema, type SignUpInput } from "@spencare/validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField, errorId } from "@/components/spencare/form-field";
import { signUpAction } from "../actions";

type CredentialsInput = Pick<SignUpInput, "email" | "password">;

export function SignUpForm({ redirectTarget }: { redirectTarget: string | null }) {
  const [serverError, setServerError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [ageError, setAgeError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<CredentialsInput>({
    resolver: zodResolver(
      signUpSchema.pick({ email: true, password: true }),
    ),
  });

  async function onSubmit(data: CredentialsInput) {
    if (!ageConfirmed) {
      setAgeError("You must be 18 or older to use Spenmate.");
      return;
    }
    setAgeError(null);
    setServerError(null);
    const payload: SignUpInput = { ...data, ageConfirmed: true };
    const result = await signUpAction(payload, redirectTarget);
    if (!result.ok) setServerError(result.error ?? "Something went wrong.");
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <FormField id="email" label="Email" error={errors.email?.message}>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          aria-invalid={!!errors.email}
          aria-describedby={errors.email ? errorId("email") : undefined}
          {...register("email")}
        />
      </FormField>

      <FormField
        id="password"
        label="Password"
        error={errors.password?.message}
        hint="At least 8 characters, with uppercase, lowercase, and a number."
      >
        <div className="relative">
          <Input
            id="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? errorId("password") : "password-hint"}
            className="pr-16"
            {...register("password")}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="absolute right-1 top-1/2 -translate-y-1/2"
            onClick={() => setShowPassword((v) => !v)}
            aria-pressed={showPassword}
          >
            {showPassword ? "Hide" : "Show"}
          </Button>
        </div>
      </FormField>

      <div className="space-y-1">
        <label
          htmlFor="ageConfirmed"
          className="flex cursor-pointer items-start gap-2.5 text-sm text-foreground"
        >
          <input
            id="ageConfirmed"
            type="checkbox"
            className="mt-0.5 shrink-0 accent-primary"
            checked={ageConfirmed}
            onChange={(e) => {
              setAgeConfirmed(e.target.checked);
              if (e.target.checked) setAgeError(null);
            }}
            aria-invalid={!!ageError}
            aria-describedby={ageError ? errorId("ageConfirmed") : undefined}
          />
          <span>I confirm I am 18 years of age or older.</span>
        </label>
        {ageError ? (
          <p id={errorId("ageConfirmed")} role="alert" className="text-sm text-destructive">
            {ageError}
          </p>
        ) : null}
      </div>

      {serverError ? (
        <p role="alert" className="text-sm text-destructive">
          {serverError}
        </p>
      ) : null}

      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Creating account…" : "Create account"}
      </Button>
    </form>
  );
}

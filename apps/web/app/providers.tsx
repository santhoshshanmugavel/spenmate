"use client";

import { ThemeProvider, type ThemeProviderProps } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

const SafeThemeProvider = ThemeProvider as React.ComponentType<
  ThemeProviderProps & { children?: React.ReactNode }
>;

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SafeThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <TooltipProvider>
        {children}
        <Toaster />
      </TooltipProvider>
    </SafeThemeProvider>
  );
}

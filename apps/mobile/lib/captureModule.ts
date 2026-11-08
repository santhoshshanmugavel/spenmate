import { NativeModules, Platform } from "react-native";

interface SpencareCaptureModuleInterface {
  isNotificationAccessGranted(): Promise<boolean>;
  enableCaptureService(): Promise<boolean>;
  openNotificationListenerSettings(): Promise<void>;
  setSession(accessToken: string, refreshToken: string, expiresAt: number): Promise<void>;
  clearSession(): Promise<void>;
}

const { SpencareCaptureModule } = NativeModules;

const stub: SpencareCaptureModuleInterface = {
  isNotificationAccessGranted: () => Promise.resolve(false),
  enableCaptureService: () => Promise.resolve(false),
  openNotificationListenerSettings: () => Promise.resolve(),
  setSession: () => Promise.resolve(),
  clearSession: () => Promise.resolve(),
};

// The native module is Android-only. On iOS return a no-op stub.
export const captureModule: SpencareCaptureModuleInterface =
  Platform.OS === "android" && SpencareCaptureModule
    ? (SpencareCaptureModule as SpencareCaptureModuleInterface)
    : stub;

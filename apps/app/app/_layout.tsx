// apps/app/app/_layout.tsx
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { Text, SafeAreaView } from "react-native";
import * as Updates from "expo-updates";
import { AuthProvider } from "../lib/auth";
import { GearThemeProvider } from "./components/design-system";

export default function RootLayout() {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    const check = async () => {
      try {
        // OTA updates are only available in enabled builds (not in dev / web).
        if (Updates.isEnabled) {
          await Updates.checkForUpdateAsync();
        }
      } catch {
        // Updates check failed — continue with the bundled JS.
      }
      setIsReady(true);
    };
    check();
  }, []);

  if (!isReady) {
    return (
      <SafeAreaView style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <StatusBar style="auto" />
        <Text>Loading Campus Gear...</Text>
      </SafeAreaView>
    );
  }

  return (
    <GearThemeProvider>
      <AuthProvider>
        <Stack>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="modules/*" options={{ title: "Modules" }} />
          <Stack.Screen name="account" options={{ title: "Account", presentation: "modal" }} />
        </Stack>
      </AuthProvider>
    </GearThemeProvider>
  );
}

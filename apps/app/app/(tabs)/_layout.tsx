// apps/app/app/(tabs)/_layout.tsx
import { Tabs } from "expo-router";
import { useTheme } from "../components/design-system";

export default function TabsLayout() {
  const theme = useTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.muted,
        tabBarStyle: {
          backgroundColor: theme.card,
          borderTopColor: theme.border,
        },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Hub" }} />
    </Tabs>
  );
}

// apps/app/app/modules/_layout.tsx
import { Stack } from "expo-router";
import { Text, View, SafeAreaView, StyleSheet } from "react-native";
import { useTheme } from "../components/design-system";

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: -0.24,
    textTransform: "uppercase",
  },
});

export default function ModulesLayout() {
  const theme = useTheme();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: theme.text }]}>Modules</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.bg } }}>
          <Stack.Screen name="*" options={{ headerShown: false }} />
        </Stack>
      </View>
    </SafeAreaView>
  );
}



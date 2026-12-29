// apps/app/app/components/design-system.tsx — shared Gear-Verse design system for Campus Gear (tokens, theme, cards, buttons, tiles, states)
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  SafeAreaView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  TextInput,
} from "react-native";
import { useColorScheme } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

// ── Theme tokens (Campus Gear: backpack/locker metaphor) ──────────────────────

export type GearPalette = {
  bg: string;
  card: string;
  text: string;
  muted: string;
  accent: string;
  accentBg: string;
  accent2: string;
  border: string;
  ink: string;
  success: string;
  warning: string;
  error: string;
  highlight: string;
  onAccent: string;
};

export const COLORS: { dark: GearPalette; light: GearPalette } = {
  dark: {
    bg: "#0C0E22",
    card: "#161A38",
    text: "#F7F7FB",
    muted: "#9AA3C7",
    accent: "#FF2E7E",
    accentBg: "#3A1233",
    accent2: "#5C8AFF",
    border: "#2A3160",
    ink: "#05060F",
    success: "#0FD6B2",
    warning: "#FFD84D",
    error: "#FF453A",
    highlight: "#FFD84D",
    onAccent: "#0C0E22",
  },
  light: {
    bg: "#FBF5EA",
    card: "#FFFFFF",
    text: "#101223",
    muted: "#5C6480",
    accent: "#C81E56",
    accentBg: "#FFE1EC",
    accent2: "#1F5BE0",
    border: "#E6DFD0",
    ink: "#101223",
    success: "#009C84",
    warning: "#A16207",
    error: "#D62020",
    highlight: "#FFD84D",
    onAccent: "#FFFFFF",
  },
};

// Secondary accent (electric blue) — around-school surfaces.
export const SKY = {
  dark: COLORS.dark.accent2,
  light: COLORS.light.accent2,
} as const;

export const SPACING = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;
export const RADIUS = { sm: 6, md: 10, lg: 14, xl: 20 } as const;
export const THEME_STORAGE_KEY = "campusgear_theme";

// ── Theme provider (manual override persisted + system default) ─────────────

export type ThemeMode = "system" | "light" | "dark";

type ThemeContextValue = {
  mode: ThemeMode;
  isDark: boolean;
  theme: GearPalette;
  toggleTheme: () => void;
  setMode: (mode: ThemeMode) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function GearThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>("system");

  useEffect(() => {
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(THEME_STORAGE_KEY);
        if (stored === "light" || stored === "dark" || stored === "system") {
          setModeState(stored);
        }
      } catch {
        // Storage unavailable — keep system theme.
      }
    })();
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    AsyncStorage.setItem(THEME_STORAGE_KEY, next).catch(() => {});
  }, []);

  const isDark = mode === "dark" || (mode === "system" && systemScheme === "dark");
  const theme = isDark ? COLORS.dark : COLORS.light;

  const toggleTheme = useCallback(() => {
    setMode(isDark ? "light" : "dark");
  }, [isDark, setMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({ mode, isDark, theme, toggleTheme, setMode }),
    [mode, isDark, theme, toggleTheme, setMode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export type ThemeValue = GearPalette & {
  isDark: boolean;
  mode: ThemeMode;
  toggleTheme: () => void;
  setMode: (mode: ThemeMode) => void;
};

export function useTheme(): ThemeValue {
  const ctx = useContext(ThemeContext);
  const systemScheme = useColorScheme();
  if (ctx) {
    return {
      ...ctx.theme,
      isDark: ctx.isDark,
      mode: ctx.mode,
      toggleTheme: ctx.toggleTheme,
      setMode: ctx.setMode,
    };
  }
  const isDark = systemScheme === "dark";
  return {
    ...(isDark ? COLORS.dark : COLORS.light),
    isDark,
    mode: "system",
    toggleTheme: () => {},
    setMode: () => {},
  };
}

// ── Components ────────────────────────────────────────────────────────────────

export function CampusGearScreen({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.bg }]}>
      {children}
    </SafeAreaView>
  );
}

export function CampusGearCard({
  children,
  style,
  featured,
}: {
  children: React.ReactNode;
  style?: any;
  featured?: boolean;
}) {
  const theme = useTheme();
  if (featured) {
    // Print panel: 2px ink outline + hard 4px offset shadow.
    return (
      <View style={[styles.featuredWrap, style]}>
        <View style={[styles.featuredShadow, { backgroundColor: theme.ink }]} />
        <View
          style={[
            styles.card,
            styles.featuredCard,
            { backgroundColor: theme.card, borderColor: theme.ink },
          ]}
        >
          {children}
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }, style]}>
      {children}
    </View>
  );
}

export function CampusGearText({
  children,
  size = 16,
  weight = "400",
  color = "text",
  opacity,
  style,
  ...rest
}: {
  children?: React.ReactNode;
  size?: number;
  weight?: "400" | "500" | "600" | "700" | "bold";
  color?: "text" | "muted";
  opacity?: number;
  style?: any;
  [key: string]: any;
} = {}) {
  const theme = useTheme();
  return (
    <Text
      style={[
        styles.text,
        styles[`size${size}`],
        styles[`weight${weight}`],
        { color: theme[color], opacity },
        style,
      ]}
      {...rest}
    >
      {children}
    </Text>
  );
}

export function CampusGearButton({
  title,
  onPress,
  variant = "primary",
  style,
  disabled,
  loading,
  loadingTitle,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  variant?: "primary" | "outline" | "ghost";
  style?: any;
  disabled?: boolean;
  loading?: boolean;
  loadingTitle?: string;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const isDisabled = !!disabled || !!loading;
  const base = [
    styles.button,
    variant === "primary"
      ? { backgroundColor: theme.accent, borderWidth: 1, borderColor: theme.accent }
      : variant === "outline"
        ? { backgroundColor: "transparent", borderWidth: 1, borderColor: theme.border }
        : { backgroundColor: "transparent", borderWidth: 0 },
  ];
  const textColor =
    variant === "primary" ? theme.onAccent : variant === "outline" ? theme.accent : theme.muted;

  return (
    <TouchableOpacity
      style={[base, disabled && { opacity: 0.5 }, style]}
      onPress={onPress}
      disabled={isDisabled}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: isDisabled }}
    >
      {loading && <ActivityIndicator size="small" color={textColor} style={{ marginRight: 8 }} />}
      <Text style={[styles.buttonText, { color: textColor }]}>
        {loading ? loadingTitle ?? title : title}
      </Text>
    </TouchableOpacity>
  );
}

export function CampusGearInput({
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  multiline,
  style,
  ...rest
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  multiline?: boolean;
  style?: any;
  [key: string]: any;
}) {
  const theme = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={theme.muted}
      secureTextEntry={secureTextEntry}
      multiline={multiline}
      style={[
        styles.input,
        { backgroundColor: theme.card, borderColor: theme.border, color: theme.text },
        multiline && { minHeight: 72, textAlignVertical: "top" as const },
        style,
      ]}
      {...rest}
    />
  );
}

export type ModuleCategory = "study" | "life" | "deals";

const CATEGORY_SHAPE: Record<ModuleCategory, string> = {
  study: "△",
  life: "○",
  deals: "□",
};

export function CampusGearModuleTile({
  id,
  title,
  subtitle,
  onPress,
  number,
  category = "study",
}: {
  id: string;
  title: string;
  subtitle: string;
  onPress: () => void;
  number?: number;
  category?: ModuleCategory;
}) {
  const theme = useTheme();
  const shapeColor = category === "life" ? theme.accent2 : theme.accent;
  return (
    <TouchableOpacity
      testID={`module-tile-${id}`}
      style={[
        styles.moduleTile,
        { backgroundColor: theme.card, borderColor: theme.border },
      ]}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`${title} — ${subtitle}`}
    >
      <View style={styles.tileTop}>
        {typeof number === "number" && (
          <View style={[styles.tileBadge, { backgroundColor: theme.accentBg }]}>
            <Text style={[styles.tileBadgeText, { color: theme.accent }]}>
              GEAR {String(number).padStart(2, "0")}
            </Text>
          </View>
        )}
        <Text style={[styles.tileShape, { color: shapeColor }]}>{CATEGORY_SHAPE[category]}</Text>
      </View>
      <View style={styles.tileContent}>
        <CampusGearText size={15} weight="700">{title}</CampusGearText>
        <CampusGearText size={12} color="muted" style={{ marginTop: 4 }}>
          {subtitle}
        </CampusGearText>
      </View>
    </TouchableOpacity>
  );
}

export function CampusGearEmptyState({
  title,
  subtitle,
  icon = "🚧",
}: {
  title: string;
  subtitle: string;
  icon?: string;
}) {
  const theme = useTheme();
  return (
    <View style={styles.emptyContainer}>
      <View
        style={[
          styles.emptyIcon,
          { backgroundColor: theme.accentBg, borderColor: theme.accent },
        ]}
      >
        <Text style={{ fontSize: 30 }}>{icon}</Text>
      </View>
      <CampusGearText size={20} weight="700" style={{ marginBottom: 8, textAlign: "center" }}>
        {title}
      </CampusGearText>
      <CampusGearText size={14} color="muted" style={{ textAlign: "center" }}>
        {subtitle}
      </CampusGearText>
    </View>
  );
}

export function CampusGearLoadingState({ message = "Loading…" }: { message?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.loadingContainer}>
      <ActivityIndicator size="large" color={theme.accent} />
      <CampusGearText size={14} color="muted" style={{ marginTop: 12 }}>
        {message}
      </CampusGearText>
    </View>
  );
}

export function CampusGearThemeToggle({ style }: { style?: any }) {
  const theme = useTheme();
  return (
    <TouchableOpacity
      style={[
        styles.themeToggle,
        { backgroundColor: theme.card, borderColor: theme.border },
        style,
      ]}
      onPress={theme.toggleTheme}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel="Toggle dark mode"
    >
      <Text style={styles.themeToggleIcon}>{theme.isDark ? "☀️" : "🌙"}</Text>
    </TouchableOpacity>
  );
}

export function CampusGearCheckboxRow({
  checked,
  onToggle,
  label,
  style,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  style?: any;
}) {
  const theme = useTheme();
  return (
    <TouchableOpacity
      style={[styles.checkboxRow, style]}
      onPress={onToggle}
      activeOpacity={0.8}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
    >
      <View
        style={[
          styles.checkboxBox,
          { borderColor: theme.ink, backgroundColor: checked ? theme.accent : "transparent" },
        ]}
      >
        {checked && <Text style={[styles.checkboxTick, { color: theme.onAccent }]}>✓</Text>}
      </View>
      <CampusGearText size={14} style={{ flex: 1 }}>
        {label}
      </CampusGearText>
    </TouchableOpacity>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1 },
  card: {
    padding: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
  featuredWrap: {
    position: "relative",
  },
  featuredShadow: {
    position: "absolute",
    top: 4,
    left: 4,
    right: -4,
    bottom: -4,
    borderRadius: RADIUS.lg,
  },
  featuredCard: {
    borderWidth: 2,
    borderRadius: RADIUS.lg,
  },
  text: {
    fontFamily: "system-ui",
    lineHeight: 22,
  },
  size12: { fontSize: 12 },
  size13: { fontSize: 13 },
  size14: { fontSize: 14 },
  size15: { fontSize: 15 },
  size16: { fontSize: 16 },
  size18: { fontSize: 18 },
  size20: { fontSize: 20 },
  size24: { fontSize: 24 },
  size28: { fontSize: 28 },
  size32: { fontSize: 32 },
  weight400: { fontWeight: "400" },
  weight500: { fontWeight: "500" },
  weight600: { fontWeight: "600" },
  weight700: { fontWeight: "700" },
  weightBold: { fontWeight: "800" },
  weightbold: { fontWeight: "800" },
  button: {
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: RADIUS.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: {
    fontSize: 16,
    fontWeight: "700",
  },
  input: {
    borderWidth: 1,
    borderRadius: RADIUS.sm,
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  moduleTile: {
    width: 148,
    height: 168,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    justifyContent: "space-between",
    padding: 12,
  },
  tileTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  tileBadge: {
    borderRadius: RADIUS.sm,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  tileBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  tileShape: {
    fontSize: 14,
    fontWeight: "700",
  },
  tileContent: {
    alignItems: "flex-start",
  },
  emptyContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: SPACING.lg,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: RADIUS.lg,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: SPACING.md,
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  themeToggle: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  themeToggleIcon: {
    fontSize: 18,
  },
  checkboxRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
  },
  checkboxBox: {
    width: 20,
    height: 20,
    borderWidth: 2,
    borderRadius: 4,
    marginRight: SPACING.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxTick: {
    fontSize: 13,
    fontWeight: "800",
    lineHeight: 15,
  },
});

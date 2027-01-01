// apps/app/app/(tabs)/index.tsx — Module grid hub (Gear-Verse theme)
import { useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
import {
  CampusGearScreen,
  CampusGearText,
  CampusGearModuleTile,
  CampusGearThemeToggle,
  useTheme,
  type ModuleCategory,
} from "../components/design-system";
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth";

const MODULES: {
  id: string;
  title: string;
  subtitle: string;
  category: ModuleCategory;
}[] = [
  { id: "pyq-oracle", title: "PYQ Oracle", subtitle: "Past exam papers", category: "study" },
  { id: "vivabot", title: "VivaBot", subtitle: "Oral exam simulator", category: "study" },
  { id: "streak", title: "Streak", subtitle: "Daily XP quests", category: "study" },
  { id: "toasttech", title: "ToastTech", subtitle: "Speaking coach", category: "life" },
  { id: "gapmap", title: "GapMap", subtitle: "Topic weakness map", category: "study" },
  { id: "shellquest", title: "ShellQuest", subtitle: "Git + terminal quests", category: "study" },
  { id: "opportunity-radar", title: "Opportunity Radar", subtitle: "Hackathons & internships", category: "deals" },
  { id: "studentpass", title: "StudentPass", subtitle: "Student discounts & packs", category: "deals" },
  { id: "first-resume", title: "FirstResume", subtitle: "ATS-safe resume builder", category: "study" },
  { id: "gigstart", title: "GigStart", subtitle: "First ₹ in college", category: "deals" },
  { id: "buildsprint", title: "BuildSprint", subtitle: "30-day project challenge", category: "study" },
  { id: "campusmap", title: "CampusMap", subtitle: "3D campus navigation", category: "life" },
  { id: "campus-guessr", title: "Campus Guessr", subtitle: "GeoGuessr for your college", category: "life" },
  { id: "campuscal", title: "CampusCal", subtitle: "College event calendar", category: "life" },
  { id: "portal-feeder", title: "Portal Feeder", subtitle: "CUIMS manual sync", category: "life" },
];

export default function HubScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { user, signOut } = useAuth();
  const [accountError, setAccountError] = useState<string | null>(null);

  const handleAccount = async () => {
    setAccountError(null);
    if (!user) return router.push("/account");
    try {
      await signOut();
    } catch {
      setAccountError("Could not clear the saved app session. Try signing out again.");
    }
  };

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 32 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 4,
          }}
        >
          <CampusGearText
            size={28}
            weight="bold"
            style={{ textTransform: "uppercase", letterSpacing: -0.28 }}
          >
            Campus Gear
          </CampusGearText>
          <CampusGearThemeToggle />
        </View>
        <CampusGearText size={16} color="muted" style={{ marginBottom: 8 }}>
          Your college companion
        </CampusGearText>

        {accountError && (
          <CampusGearText size={14} style={{ color: theme.error }} accessibilityLiveRegion="polite">
            {accountError}
          </CampusGearText>
        )}
        <TouchableOpacity
          onPress={handleAccount}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel={user ? `${user.portal_user_id}, sign out` : "Connect CUIMS"}
          style={{ minHeight: 44, justifyContent: "center", marginBottom: 12 }}
        >
          <CampusGearText
            size={14}
            weight="600"
            style={{ color: user ? theme.muted : theme.accent }}
          >
            {user ? `${user.portal_user_id} · Sign out` : "Connect CUIMS"}
          </CampusGearText>
        </TouchableOpacity>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 12, paddingRight: 8, paddingBottom: 4 }}
        >
          {MODULES.map((m, index) => (
            <CampusGearModuleTile
              key={m.id}
              id={m.id}
              number={index + 1}
              category={m.category}
              title={m.title}
              subtitle={m.subtitle}
              onPress={() => router.push(`/modules/${m.id}`)}
            />
          ))}
        </ScrollView>
      </ScrollView>
    </CampusGearScreen>
  );
}

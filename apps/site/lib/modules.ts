// apps/site/lib/modules.ts — single source of truth for the 15 Campus Gear modules

export type ModuleCategory = "study" | "life" | "deals";

export interface GearModule {
  id: string;
  n: number;
  title: string;
  subtitle: string;
  category: ModuleCategory;
  description: string;
  points: [string, string, string];
  cta: { href: string; label: string };
}

export interface CategoryInfo {
  key: ModuleCategory;
  label: string;
  shape: string;
  blurb: string;
}

export const SHAPES: Record<ModuleCategory, string> = {
  study: "△",
  life: "○",
  deals: "□",
};

export const CATEGORY_LABELS: Record<ModuleCategory, string> = {
  study: "Study",
  life: "Life",
  deals: "Deals",
};

export const CATEGORIES: CategoryInfo[] = [
  { key: "study", label: "Study", shape: "△", blurb: "Classes, exams and skills." },
  { key: "life", label: "Life", shape: "○", blurb: "Campus, events and speaking." },
  { key: "deals", label: "Deals", shape: "□", blurb: "Opportunities, gigs and discounts." },
];

const START_CTA = { href: "/portal-connect", label: "Connect CUIMS to start" };

export const MODULES: GearModule[] = [
  {
    id: "pyq-oracle",
    n: 1,
    title: "PYQ Oracle",
    subtitle: "Past exam papers",
    category: "study",
    description:
      "Study from real past papers. See which topics repeat year after year and practise with a mock paper.",
    points: [
      "Topic weightage built from past papers",
      "Question bank sorted by marks and year",
      "Share a mock paper with your study group",
    ],
    cta: START_CTA,
  },
  {
    id: "vivabot",
    n: 2,
    title: "VivaBot",
    subtitle: "Oral exam simulator",
    category: "study",
    description:
      "Practise oral exams out loud. Answer topic-wise questions and get a score with quick feedback.",
    points: [
      "Topic-wise viva questions",
      "Instant grade with a letter score",
      "Share your graded viva session",
    ],
    cta: START_CTA,
  },
  {
    id: "streak",
    n: 3,
    title: "Streak",
    subtitle: "Daily XP quests",
    category: "study",
    description:
      "Check in every day, earn XP and keep your study streak alive. Small steps add up fast.",
    points: [
      "Daily check-in with XP",
      "Current and best streak at a glance",
      "Share your streak card",
    ],
    cta: START_CTA,
  },
  {
    id: "toasttech",
    n: 4,
    title: "ToastTech",
    subtitle: "Speaking coach",
    category: "life",
    description:
      "Paste a speech or talk and get a toast score with pace, filler words and duration feedback.",
    points: [
      "Words per minute and talk length",
      "Filler word breakdown",
      "Share your speaking report",
    ],
    cta: START_CTA,
  },
  {
    id: "gapmap",
    n: 5,
    title: "GapMap",
    subtitle: "Topic weakness map",
    category: "study",
    description:
      "Enter your internal marks and see which topics are pulling your score down before the exam does.",
    points: [
      "Coverage percentage per course",
      "Weak and strong topic lists",
      "Step-by-step fix plan",
    ],
    cta: START_CTA,
  },
  {
    id: "shellquest",
    n: 6,
    title: "ShellQuest",
    subtitle: "Git + terminal quests",
    category: "study",
    description:
      "Learn Git, Linux, Bash, Python, SQL, web, Docker, DSA and more with short hands-on quests you can finish in one sitting.",
    points: [
      "16 tracks, 64 quests",
      "Filter by track or search every quest",
      "XP and level per track",
    ],
    cta: START_CTA,
  },
  {
    id: "opportunity-radar",
    n: 7,
    title: "Opportunity Radar",
    subtitle: "Hackathons & internships",
    category: "deals",
    description:
      "Find hackathons, internships and scholarships that match your branch, year and CGPA.",
    points: [
      "Match score on every listing",
      "Deadline and eligibility in one place",
      "Share a shortlist with friends",
    ],
    cta: START_CTA,
  },
  {
    id: "studentpass",
    n: 8,
    title: "StudentPass",
    subtitle: "Student discounts & packs",
    category: "deals",
    description:
      "One pass for student-only discounts and starter packs. See what you can claim and track it.",
    points: [
      "Curated student benefits",
      "Track what you have claimed",
      "Share your pass",
    ],
    cta: START_CTA,
  },
  {
    id: "first-resume",
    n: 9,
    title: "FirstResume",
    subtitle: "ATS-safe resume builder",
    category: "study",
    description:
      "Build a clean resume from your profile, run an ATS check and export it as PDF, Word or plain text before you send it out.",
    points: [
      "ATS score and fix tips",
      "Export as PDF, .doc or plain text",
      "Version history and shareable preview",
    ],
    cta: START_CTA,
  },
  {
    id: "gigstart",
    n: 10,
    title: "GigStart",
    subtitle: "First ₹ in college",
    category: "deals",
    description:
      "Turn a skill into your first paid gig. Set your packages and pricing, then share your gig card.",
    points: [
      "Skill-first profile",
      "Package and pricing builder",
      "Share your gig card",
    ],
    cta: START_CTA,
  },
  {
    id: "buildsprint",
    n: 11,
    title: "BuildSprint",
    subtitle: "Project build sprints",
    category: "study",
    description:
      "Pick a challenge from four levels — Beginner to Hacker — log a day at a time and finish with a project you can actually show.",
    points: [
      "48 challenges across 4 levels",
      "Day-by-day progress with a project link",
      "Share your sprint card",
    ],
    cta: START_CTA,
  },
  {
    id: "campusmap",
    n: 12,
    title: "CampusMap",
    subtitle: "Campus navigation map",
    category: "life",
    description:
      "Find buildings, labs and food spots on campus with local tips on an interactive OpenStreetMap view.",
    points: [
      "Interactive campus map",
      "Building tips and directions",
      "Share the campus map",
    ],
    cta: START_CTA,
  },
  {
    id: "campus-guessr",
    n: 13,
    title: "Campus Guessr",
    subtitle: "GeoGuessr for your college",
    category: "life",
    description:
      "Guess where each campus photo was taken, score points for how close you get and climb the leaderboard.",
    points: [
      "Photo rounds with hints",
      "Distance-based scoring",
      "Share your score card",
    ],
    cta: START_CTA,
  },
  {
    id: "campuscal",
    n: 14,
    title: "CampusCal",
    subtitle: "College event calendar",
    category: "life",
    description:
      "See what's happening on campus and add your own club events so nobody misses out.",
    points: [
      "Club and fest listings",
      "Date, time and venue",
      "Share upcoming events",
    ],
    cta: START_CTA,
  },
  {
    id: "portal-feeder",
    n: 15,
    title: "Portal Feeder",
    subtitle: "CUIMS manual sync",
    category: "life",
    description:
      "Connect CUIMS once, solve the CAPTCHA yourself and sync your attendance and marks.",
    points: [
      "Password encrypted on the server",
      "CAPTCHA stays manual and human-solved",
      "Share sync status, never credentials",
    ],
    cta: { href: "/portal", label: "Connect CUIMS" },
  },
];

export function modulesByCategory(category: ModuleCategory): GearModule[] {
  return MODULES.filter((m) => m.category === category);
}

export function findModule(id: string): GearModule | undefined {
  return MODULES.find((m) => m.id === id);
}

export function moduleHref(module: Pick<GearModule, "id">): string {
  return `/modules/${module.id}`;
}

// Registry mapping every module id from lib/modules.ts to its client view.

import type { ComponentType } from "react";
import type { ModuleViewProps } from "./_ui";
import BuildSprint from "./BuildSprint";
import CampusCal from "./CampusCal";
import CampusGuessr from "./CampusGuessr";
import CampusMap from "./CampusMap";
import FirstResume from "./FirstResume";
import GapMap from "./GapMap";
import GigStart from "./GigStart";
import OpportunityRadar from "./OpportunityRadar";
import PortalFeeder from "./PortalFeeder";
import PyqOracle from "./PyqOracle";
import ShellQuest from "./ShellQuest";
import StreakTool from "./StreakTool";
import StudentPass from "./StudentPass";
import ToastTech from "./ToastTech";
import VivaBot from "./VivaBot";

export const MODULE_VIEWS: Record<string, ComponentType<ModuleViewProps>> = {
  "pyq-oracle": PyqOracle,
  vivabot: VivaBot,
  streak: StreakTool,
  toasttech: ToastTech,
  gapmap: GapMap,
  shellquest: ShellQuest,
  "opportunity-radar": OpportunityRadar,
  studentpass: StudentPass,
  "first-resume": FirstResume,
  gigstart: GigStart,
  buildsprint: BuildSprint,
  campusmap: CampusMap,
  "campus-guessr": CampusGuessr,
  campuscal: CampusCal,
  "portal-feeder": PortalFeeder,
};

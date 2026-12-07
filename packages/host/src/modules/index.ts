import type { HostModuleFactory } from "../module.js";
import { sessionModule } from "./session.js";
import { turnModule } from "./turn.js";
import { modelModule } from "./model.js";
import { providersModule } from "./providers.js";
import { approvalsModule } from "./approvals.js";
import { extensionsModule } from "./extensions.js";
import { skillsModule } from "./skills.js";
import { mcpModule } from "./mcp.js";
import { notificationsModule } from "./notifications.js";
import { artifactsModule } from "./artifacts.js";
import { filesModule } from "./files.js";
import { worktreeCommands } from "./worktrees.js";
import { appsModule } from "./apps.js";
import { hostModule } from "./host.js";
import { expertsModule } from "./experts.js";
import { memoryModule } from "./memory.js";
import { libraryModule } from "./library.js";
import { knowledgeModule } from "./knowledge.js";
import { knowledgeLibraryModule } from "./knowledge-library.js";
import { automationModule } from "./automation.js";
import { projectsModule } from "./projects.js";
import { dataModule } from "./data.js";
import { updateModule } from "./update.js";
import { logsModule } from "./logs.js";
import { pluginsModule } from "./plugins.js";
import { evolutionModule } from "./evolution.js";
import { discoverModule } from "./discover.js";
/**
 * The §5.3 host modules, in assembly order. `files` stays last: its service handlers were
 * spread after the command literal before the split, so it keeps the last word on a key.
 */
export const HOST_MODULES: readonly HostModuleFactory[] = [
  sessionModule,
  turnModule,
  modelModule,
  providersModule,
  approvalsModule,
  extensionsModule,
  skillsModule,
  mcpModule,
  notificationsModule,
  artifactsModule,
  expertsModule,
  memoryModule,
  libraryModule,
  knowledgeModule,
  knowledgeLibraryModule,
  automationModule,
  projectsModule,
  dataModule,
  updateModule,
  logsModule,
  hostModule,
  filesModule,
  worktreeCommands,
  appsModule,
  pluginsModule,
  evolutionModule,
  discoverModule,
];

import type { SkillsModule } from "./skills";
import type { AskUserModule } from "./ask-user";
import type { ShareToUserModule } from "./share-to-user";
import type { SearchModule } from "./search";
import type { MemoryModule } from "./memory";
import type { ImageGenerationModule } from "./image-generation";
import type { ToolboxModule } from "./toolbox";

/**
 * The built-in feature modules, one per `Feature` flag (`src/shared/schema.ts`). The flag
 * decides whether a session or worker gets the module; this type holds the instances.
 *
 * | Feature flag       | Module            |
 * | ------------------ | ----------------- |
 * | `skills`           | `skills`          |
 * | `ask_user`         | `askUser`         |
 * | `share_to_user`    | `shareToUser`     |
 * | `search`           | `search`          |
 * | `memory`           | `memory`          |
 * | `image_generation` | `imageGeneration` |
 * | (none, always on)  | `toolbox`         |
 *
 * Keep both in step: a new `Feature` needs a module here, and `buildMcpServersConfig` and
 * the worker socket routes must handle it. Workers only get the flags in `WORKER_FEATURES`.
 *
 * Sessions and the assistant (with its workers) read the same instances. The MCP builders and
 * socket routes serve agent subprocesses, and the in-process methods (`askUser`,
 * `shareToUser`, `search`) serve the assistant's own tools.
 */
export interface FeatureModules {
  skills: SkillsModule;
  askUser: AskUserModule;
  shareToUser: ShareToUserModule;
  search: SearchModule;
  memory: MemoryModule;
  imageGeneration: ImageGenerationModule;
  toolbox: ToolboxModule;
}

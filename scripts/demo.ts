// Try Cherry without a Canvas account: starts the fake Canvas (scripts/fake-canvas.ts) and the
// app, connected to it, with its own data folder (data/demo), so your real settings and files are
// untouched.
//
//   npm run demo     (http://localhost:3221)
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.COURSE_DESK_DATA_DIR ??= path.join(root, "data", "demo");
process.env.PORT ??= "3221";

const { startFakeCanvas, FAKE_TOKEN } = await import("./fake-canvas.ts");
const canvasPort = Number(process.env.FAKE_CANVAS_PORT ?? 3299);
await startFakeCanvas(canvasPort);
console.log(`Fake Canvas running at http://localhost:${canvasPort}`);

const { getSettings, updateSettings } = await import("../server/settings.ts");
if (!getSettings().canvasToken) updateSettings({ canvasUrl: `http://localhost:${canvasPort}`, canvasToken: FAKE_TOKEN });
await import("../server/index.ts");

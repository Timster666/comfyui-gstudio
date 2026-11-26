// Adds "Open gstudio" to ComfyUI's View menu and command palette: gstudio opens in a new browser tab.
import { app } from "/scripts/app.js";

app.registerExtension({
  name: "gstudio.launcher",
  commands: [{ id: "GStudio.Open", label: "Open gstudio", icon: "pi pi-video", function: () => window.open("/comfyui-gstudio", "_blank") }],
  menuCommands: [{ path: ["View"], commands: ["GStudio.Open"] }],
});

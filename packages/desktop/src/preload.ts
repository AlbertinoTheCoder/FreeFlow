import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("freeflowDesktop", {
  isDesktop: true,
  platform: process.platform,
});

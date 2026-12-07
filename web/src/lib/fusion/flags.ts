import { getPreferences } from "./preferences";
export const FUSION_VERSION = "0.3.0-fusion";
export const fusionEnabled = () => getPreferences().engine !== "legacy";
export function setFusion(on: boolean) { localStorage.setItem("mq_fusion", on ? "1" : "0"); }

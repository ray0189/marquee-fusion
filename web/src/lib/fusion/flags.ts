import { getPreferences } from "./preferences";
export const FUSION_VERSION = "0.3.0-fusion";
export const fusionEnabled = () => getPreferences().engine !== "legacy";

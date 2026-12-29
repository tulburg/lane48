export const EFFORTS = { off: "Off", low: "Low", high: "High", xhigh: "Extra high" };
export const DEFAULT_EFFORT = "high";
export const isEffort = (value) => typeof value === "string" && Object.hasOwn(EFFORTS, value);

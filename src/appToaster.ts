import { Position, Toaster } from "@blueprintjs/core";

let appToaster: ReturnType<typeof Toaster.create> | null = null;

export const getAppToaster = (): ReturnType<typeof Toaster.create> | null => {
  if (typeof window !== "undefined" && !appToaster) {
    try {
      appToaster = Toaster.create({
        position: Position.BOTTOM_RIGHT,
      });
    } catch {
      // Headless or test environments where DOM is not fully available
    }
  }
  return appToaster;
};

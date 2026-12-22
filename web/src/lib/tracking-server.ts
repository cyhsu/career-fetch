import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-fetch";

export async function trackingModule() {
  const url = pathToFileURL(rootScript("tracking-sync")).href;
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}

export function startTrackingClock() {
  async function check() {
    try {
      const { webTick } = await trackingModule();
      await webTick(careerOpsRoot());
    } catch {
      console.error("Tracking check failed. Check onboarding, account access and the daily briefing.");
    } finally {
      setTimeout(check, 5 * 60_000).unref();
    }
  }
  setTimeout(check, 5_000).unref();
}

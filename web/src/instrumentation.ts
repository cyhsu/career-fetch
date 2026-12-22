export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.CAREER_FETCH_TRACKING_SESSION) return;
  const { startTrackingClock } = await import("./lib/tracking-server");
  startTrackingClock();
}

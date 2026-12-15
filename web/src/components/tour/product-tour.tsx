"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Compass, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { useLocale, useT } from "@/components/i18n-provider";
import { LOCALES, LOCALE_NAMES } from "@/lib/i18n";
import {
  TOUR_STEPS,
  TOUR_STORAGE_KEY,
  TOUR_VERSION,
  parseTourState,
  placeCard,
  resolveTarget,
  shouldOfferTour,
} from "@/lib/tour/steps.mjs";

// First-run product tour. On the first visit a dialog offers it; "Start the
// tour" walks the steps in lib/tour/steps.mjs, dimming the page except the
// element each step is about and putting the explanation beside it. The
// sidebar's "Product tour" button replays it. Nothing here reads or writes the
// user's files: the only state is one localStorage entry saying the tour was
// seen, so the offer is not repeated.

const START_EVENT = "co-tour-start";
const CARD_WIDTH = 340;
const PAD = 6; // breathing room around the highlighted element

type Rect = { top: number; left: number; width: number; height: number };

function readState() {
  try {
    return parseTourState(localStorage.getItem(TOUR_STORAGE_KEY));
  } catch {
    // Blocked storage: treat it as seen, so the offer does not reappear on
    // every page load when it cannot be remembered.
    return { status: "dismissed" as const, version: TOUR_VERSION };
  }
}

function saveState(status: "done" | "dismissed") {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify({ status, version: TOUR_VERSION }));
  } catch {
    // The tour still closes; it just may be offered again next visit.
  }
}

function findTarget(name: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-tour="${CSS.escape(name)}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  // Present but hidden (the desktop sidebar on a phone): not a usable target.
  return r.width > 0 && r.height > 0 ? el : null;
}

export function ProductTour({ autoOffer = true }: { autoOffer?: boolean }) {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const [offer, setOffer] = useState(false);
  const [index, setIndex] = useState<number | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardHeight, setCardHeight] = useState(220);
  const cardRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (autoOffer && shouldOfferTour(readState())) setOffer(true);
    const start = () => {
      setOffer(false);
      setIndex(0);
    };
    window.addEventListener(START_EVENT, start);
    return () => window.removeEventListener(START_EVENT, start);
  }, [autoOffer]);

  const step = index === null ? null : TOUR_STEPS[index];

  // Measure the current step's element, and re-measure on scroll and resize so
  // the highlight follows it.
  const measure = useCallback(() => {
    if (!step) return;
    const name = resolveTarget(step, (n: string) => findTarget(n) !== null);
    const el = name ? findTarget(name) : null;
    if (!el) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setRect({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    const name = resolveTarget(step, (n: string) => findTarget(n) !== null);
    const el = name ? findTarget(name) : null;
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step, measure]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [index, rect]);

  const finish = useCallback((status: "done" | "dismissed") => {
    saveState(status);
    setIndex(null);
    setRect(null);
  }, []);

  useEffect(() => {
    if (index === null) return;
    nextRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish("dismissed");
      else if (e.key === "ArrowRight") setIndex((i) => (i === null ? i : Math.min(i + 1, TOUR_STEPS.length - 1)));
      else if (e.key === "ArrowLeft") setIndex((i) => (i === null ? i : Math.max(i - 1, 0)));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, finish]);

  if (offer) {
    return (
      <Modal
        isOpen
        onClose={() => {
          saveState("dismissed");
          setOffer(false);
        }}
        labelledBy="tour-offer-title"
        initialFocusRef={startRef}
        overlayClassName="z-[90]"
        panelClassName="max-w-md"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand-text">
            <Compass className="size-5" aria-hidden />
          </span>
          <div>
            <h2 id="tour-offer-title" className="font-display text-xl text-landing">{t("Welcome to career-fetch")}</h2>
            <p className="mt-1.5 text-sm text-muted">
              {t("Want a quick tour? It shows, in order, where to add your resume, how to score a job, and where to track what you applied to. About a minute.")}
            </p>
          </div>
        </div>
        {/* Pick the language before the tour starts: every step and the rest of
            the interface follow it, and it is remembered for later visits. */}
        <div className="mt-5" role="group" aria-labelledby="tour-offer-language">
          <p id="tour-offer-language" className="mb-2 text-xs font-medium text-muted">{t("Language")}</p>
          <div className="flex gap-2">
            {LOCALES.map((l) => (
              <button
                key={l}
                type="button"
                lang={l}
                aria-pressed={locale === l}
                onClick={() => setLocale(l)}
                className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${locale === l ? "border-brand bg-brand-soft text-brand-text" : "border-border text-muted hover:bg-surface-hover hover:text-foreground"}`}
              >
                {LOCALE_NAMES[l]}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              saveState("dismissed");
              setOffer(false);
            }}
            className="rounded-full px-4 py-2 text-sm text-muted hover:bg-surface-hover hover:text-foreground"
          >
            {t("Not now")}
          </button>
          <button
            ref={startRef}
            type="button"
            onClick={() => {
              setOffer(false);
              setIndex(0);
            }}
            className="rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-200"
          >
            {t("Start the tour")}
          </button>
        </div>
        <p className="mt-4 text-xs text-faint">{t("You can replay it any time from the compass icon at the bottom of the sidebar.")}</p>
      </Modal>
    );
  }

  if (!step || index === null) return null;

  const last = index === TOUR_STEPS.length - 1;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const width = Math.min(CARD_WIDTH, viewport.width - 24);
  const pos = placeCard(rect, viewport, { width, height: cardHeight });

  return (
    <div className="fixed inset-0 z-[90]" role="presentation">
      {/* The dimmed page. With a target, a box-shadow around the cut-out does the
          dimming, so the element itself stays bright and visible. Clicks on the
          page are blocked while the tour runs, so a stray click cannot navigate
          away mid-step. */}
      {rect ? (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-xl ring-2 ring-brand transition-all duration-200"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, boxShadow: "0 0 0 9999px rgba(0,0,0,0.62)" }}
        />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-black/60" />
      )}
      <div className="fixed inset-0" onMouseDown={(e) => e.preventDefault()} />

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-step-title"
        aria-describedby="tour-step-body"
        className="fixed rounded-2xl border border-brand/40 bg-surface p-5 shadow-2xl transition-[top,left] duration-200"
        style={{ top: pos.top, left: pos.left, width }}
      >
        <button
          type="button"
          onClick={() => finish("dismissed")}
          aria-label={t("Close the tour")}
          className="absolute right-3 top-3 rounded-md p-1 text-faint hover:bg-surface-hover hover:text-foreground"
        >
          <X className="size-4" />
        </button>
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-faint">
          {t("Step {n} of {total}", { n: index + 1, total: TOUR_STEPS.length })}
        </p>
        <h2 id="tour-step-title" className="mt-1 pr-6 text-base font-medium text-foreground">{t(step.title)}</h2>
        <p id="tour-step-body" className="mt-2 text-sm leading-relaxed text-muted">{t(step.body)}</p>

        <div className="mt-4 flex items-center gap-1" aria-hidden>
          {TOUR_STEPS.map((s, i) => (
            <span key={s.id} className={`h-1 flex-1 rounded-full ${i <= index ? "bg-brand" : "bg-surface-hover"}`} />
          ))}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <button type="button" onClick={() => finish("dismissed")} className="text-xs text-muted hover:text-foreground">
            {t("Skip tour")}
          </button>
          <div className="flex gap-2">
            {index > 0 && (
              <button
                type="button"
                onClick={() => setIndex(index - 1)}
                className="rounded-full border border-border px-3 py-1.5 text-sm text-foreground hover:bg-surface-hover"
              >
                {t("Back")}
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              onClick={() => (last ? finish("done") : setIndex(index + 1))}
              className="rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground hover:bg-brand-200"
            >
              {last ? t("Finish") : t("Next")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Sidebar button that replays the tour.
export function TourLauncher() {
  const t = useT();
  return (
    <button
      type="button"
      data-tour="tour-launcher"
      aria-label={t("Product tour")}
      title={t("Product tour")}
      onClick={() => window.dispatchEvent(new Event(START_EVENT))}
      className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground"
    >
      <Compass className="size-4" aria-hidden />
    </button>
  );
}

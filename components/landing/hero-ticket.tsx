"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { casablancaTime } from "./casablanca-clock";

// The hero's one heartbeat (owner, Dec 11): a kitchen ticket drawn like the board's (table, placed time, minutes
// pill, tick scale, state). It counts its minutes in preparation and, when it would go off tempo, a fresh ticket
// for another table replaces it: the hero never sits off tempo. Thresholds as the board: target 15 min, drifting
// from 12 (80 %). One simulated minute every 3 s.
// Pause / play (WCAG 2.2.2: moving and auto-updating content can be paused) drives ALL the hero's motion (Dec 13):
// the ticket's count, and through data-motion="on" on the scene the metronome's swing and the floating ticket and
// devices (CSS, transform only, paused unless "on"). Starts paused under reduced motion and Save-Data; it also
// waits while off screen or while the tab is hidden. The server renders everything still (no data-motion).
const START = 4;
const DRIFT = 12;
const LAST = 14; // the next step would be well into drifting: a fresh ticket comes instead
const STEP_MS = 3000;
const TICKS = 10;

type Ticket = { table: string; items: { q: string; name: string }[] };

export function HeroTicket() {
  const t = useTranslations("Landing.heroTicket");
  const tickets = t.raw("tickets") as Ticket[];
  const [{ idx, n, fresh }, setStep] = useState({ idx: 0, n: START, fresh: false });
  const [playing, setPlaying] = useState(false);
  const [placed, setPlaced] = useState("");
  const [visible, setVisible] = useState(true);
  const slot = useRef<HTMLDivElement>(null);

  // Start on mount unless the visitor asked for less motion or less data.
  useEffect(() => {
    const save = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the preference is only known in the browser
    setPlaying(!save && !reduce);
  }, []);

  // Only run while the ticket is on screen and the tab is visible.
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    let onScreen = true;
    const apply = () => setVisible(onScreen && document.visibilityState === "visible");
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      apply();
    });
    io.observe(el);
    document.addEventListener("visibilitychange", apply);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", apply);
    };
  }, []);

  useEffect(() => {
    if (!playing || !visible) return;
    const id = window.setInterval(() => {
      setStep((s) => (s.n >= LAST ? { idx: (s.idx + 1) % tickets.length, n: START, fresh: true } : { ...s, n: s.n + 1, fresh: false }));
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [playing, visible, tickets.length]);

  // Placed time: now minus the minutes in preparation (plus the 4 minutes of the mockup).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the clock is only known in the browser
    setPlaced(casablancaTime(new Date(Date.now() - (n + 4) * 60000)));
  }, [n, idx]);

  // The scene's CSS motion follows the same state (the global reduced-motion rule removes it altogether).
  useEffect(() => {
    const scene = slot.current?.closest(".l-scene");
    if (scene) scene.setAttribute("data-motion", playing && visible ? "on" : "off");
  }, [playing, visible]);
  // The header's beat (Tempo header) follows the visitor's choice only: it keeps beating past the hero.
  useEffect(() => {
    const root = slot.current?.closest(".landing");
    if (root) root.setAttribute("data-motion-user", playing ? "on" : "off");
  }, [playing]);

  const ticket = tickets[idx];
  const drifting = n >= DRIFT;
  const reached = Math.min(TICKS, Math.round(n / 2)); // the mockup's scale: one tick per 2 minutes

  return (
    <>
    <div className="l-ticket-slot" ref={slot}>
      <div className="l-float l-float-ticket">
      <div
        key={idx}
        className={`l-ticket l-glass l-refract ${drifting ? "is-drift" : ""} ${fresh ? "is-fresh" : ""}`}
        role="img"
        aria-label={t("label", { table: ticket.table, n, drifting: drifting ? "yes" : "no" })}
      >
        <div className="l-t-top">
          <div>
            <div className="l-t-table">{t("table", { n: ticket.table })}</div>
            <div className="l-t-placed l-mono">{placed ? t("placed", { time: placed }) : " "}</div>
          </div>
          <span className={`l-pill l-mono ${drifting ? "is-drift" : "is-on"}`}>
            <span aria-hidden="true">{drifting ? "◐" : "◷"}</span>
            {t("minutes", { n })}
          </span>
        </div>
        <div className="l-ticks" aria-hidden="true">
          {Array.from({ length: TICKS }, (_, i) => (
            <i key={i} className={i < reached ? "hit" : ""} />
          ))}
        </div>
        <p className="l-t-state">{drifting ? t("drifting") : ""}</p>
        <ul className="l-t-items">
          {ticket.items.map((it) => (
            <li key={it.name}>
              <b className="l-mono" dir="ltr">
                {it.q}×
              </b>{" "}
              {it.name}
            </li>
          ))}
        </ul>
      </div>
      </div>
    </div>
      <button type="button" className="l-pause l-glass l-glass-photo" aria-pressed={!playing} onClick={() => setPlaying((p) => !p)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5l11 7-11 7z" />}
        </svg>
        {playing ? t("pause") : t("play")}
      </button>
    </>
  );
}

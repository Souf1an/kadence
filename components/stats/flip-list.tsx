"use client";

import { Component, createRef, type ReactNode } from "react";

// Sales motion, step 5 (Dec 19): Top dishes glide to their new rank, and their fills move to the new share.
//  - The server renders the rows in their final order: the DOM order is always the final rank. Motion is only a transform
//    (and opacity for a dish that enters) laid on top; a dish that leaves is simply gone.
//  - A class, for getSnapshotBeforeUpdate: it reads where every row and fill IS ON SCREEN (mid-glide included) just before
//    React changes them, so a new range continues from there.
//  - Rows move only when the list itself changed (another order or other dishes). A fill moves when its share changed, or
//    with its row (the browser would drop a CSS transition on a row React moves, so the fills are animated here).
//  - Nothing on first load or arrival (no update), with reduced motion, in a hidden tab, or while the list is not shown.
const MS = 400; // as long as the numbers roll (components/stats/roll.tsx)
const EASE = "cubic-bezier(0.33, 1, 0.68, 1)"; // cubic ease-out, theirs too

type Row = { top: number; x: number; share: string };
type Snapshot = { order: Element[]; rows: Map<Element, Row> };

const fillOf = (row: Element) => row.querySelector<HTMLElement>(".top-dish-bar i");
const shift = (el: Element) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
const stop = (el: Element | null) => el?.getAnimations().forEach((a) => a.cancel());

export class FlipList extends Component<{ className: string; children: ReactNode }> {
  private list = createRef<HTMLOListElement>();

  getSnapshotBeforeUpdate(): Snapshot | null {
    const list = this.list.current;
    if (!list || list.getClientRects().length === 0) return null;
    const origin = list.getBoundingClientRect().top; // rows are placed within the list: scrolling does not count
    const order = [...list.children];
    const rows = new Map<Element, Row>();
    for (const row of order) {
      const fill = fillOf(row);
      rows.set(row, { top: row.getBoundingClientRect().top - origin, x: fill ? shift(fill) : 0, share: fill?.style.getPropertyValue("--r") ?? "" });
    }
    return { order, rows };
  }

  componentDidUpdate(_props: unknown, _state: unknown, snapshot: Snapshot | null) {
    const list = this.list.current;
    if (!list || !snapshot || list.getClientRects().length === 0) return;
    const now = [...list.children];
    const changed = now.length !== snapshot.order.length || now.some((row, i) => row !== snapshot.order[i]);
    const still = document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timing = { duration: MS, easing: EASE };
    for (const row of now) {
      const was = snapshot.rows.get(row);
      const fill = fillOf(row);
      if (still) {
        stop(row);
        stop(fill);
        continue;
      }
      if (!was) {
        row.animate([{ opacity: 0, transform: "translateY(-16px)" }, { opacity: 1, transform: "none" }], timing);
        continue;
      }
      if (changed) {
        stop(row); // so that the rectangle below is the row's final place
        const dy = was.top - (row.getBoundingClientRect().top - list.getBoundingClientRect().top);
        if (Math.abs(dy) > 1) row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], timing);
      }
      if (fill && (changed || fill.style.getPropertyValue("--r") !== was.share)) {
        stop(fill);
        const to = shift(fill);
        if (Math.abs(was.x - to) > 0.5) fill.animate([{ transform: `translateX(${was.x}px)` }, { transform: `translateX(${to}px)` }], timing);
      }
    }
  }

  render() {
    return (
      <ol ref={this.list} className={this.props.className}>
        {this.props.children}
      </ol>
    );
  }
}

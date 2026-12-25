"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useTranslations } from "next-intl";
import { removeDishPhoto, uploadDishPhoto } from "@/lib/dish-photos";
import { centreCrop, clampCrop, decodePhoto, encodePhoto, PhotoPrepError, type Crop } from "@/lib/photo-encode";
import { DishPhoto } from "@/components/dish-photo";

// The photo slot of the owner dish editor: Add photo, or Replace and Remove. A chosen file is decoded,
// cropped to a square the owner can move (pointer drag or arrow keys), resized and re-encoded IN THE
// BROWSER (lib/photo-encode.ts: EXIF and GPS never leave the device, WebP with the JPEG fallback), then
// sent to the server action, which checks every byte again (lib/dish-photo-core.ts).
// On Android the button first asks "Take a photo" or "Choose from gallery" (its picker offers no camera);
// iPhone/iPad have that choice in their own menu, and computers open the file window directly.
// In the demo the buttons are disabled and say why ("This action is disabled in the demo.").

const PREVIEW = 240; // css px of the square crop preview
const STEP = 0.05; // an arrow key moves the crop by 5% of its side

// Android phones and tablets. A large tablet asks for desktop sites and then calls itself Linux: a Linux
// device whose main pointer is a finger counts too (a Linux laptop with a touch screen does not).
function isAndroid(): boolean {
  const brands = navigator as Navigator & { userAgentData?: { platform?: string } };
  if (brands.userAgentData?.platform === "Android" || /Android/i.test(navigator.userAgent)) return true;
  return /Linux/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}
const never = () => () => {};

type Status = { kind: "error"; code: string } | { kind: "ok"; key: "photoSaved" | "photoRemoved" } | null;

export function DishPhotoEditor({ slug, dishId, thumbUrl, demo }: { slug: string; dishId: string; thumbUrl: string | null; demo: boolean }) {
  const t = useTranslations("MenuEditor");
  const tErr = useTranslations("Errors");
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const sourceTitle = useId();
  const android = useSyncExternalStore(never, isAndroid, () => false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; crop: Crop } | null>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [preparing, setPreparing] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = preparing || pending;

  // Draw the current crop into the preview canvas (device pixels for a sharp preview).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bitmap || !crop) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(PREVIEW * dpr);
    canvas.height = Math.round(PREVIEW * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, crop.x, crop.y, crop.side, crop.side, 0, 0, canvas.width, canvas.height);
  }, [bitmap, crop]);

  // Free the decoded image when it is replaced or the editor goes away.
  useEffect(() => () => bitmap?.close(), [bitmap]);

  const reset = () => {
    setBitmap(null);
    setCrop(null);
  };

  // Both inputs end here. The value is emptied at once, so the same photo can be picked again.
  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    void onFile(file);
  }

  // Close the menu first, then open the picker, both inside the same tap (the browser asks for one).
  function pickFrom(input: React.RefObject<HTMLInputElement | null>) {
    sourceRef.current?.close();
    input.current?.click();
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setStatus(null);
    setPreparing(true);
    try {
      const b = await decodePhoto(file);
      setBitmap(b);
      setCrop(centreCrop(b.width, b.height));
    } catch (e) {
      setStatus({ kind: "error", code: e instanceof PhotoPrepError ? e.code : "PHOTO_UNSUPPORTED" });
      reset();
    } finally {
      setPreparing(false);
    }
  }

  function move(dx: number, dy: number) {
    if (!bitmap || !crop) return;
    setCrop(clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, bitmap.width, bitmap.height));
  }

  function onKey(e: React.KeyboardEvent) {
    if (!crop) return;
    const d = Math.max(1, Math.round(crop.side * STEP));
    // Arrow keys move the crop the way the arrow points on screen, in both writing directions.
    const keys: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
    const k = keys[e.key];
    if (!k) return;
    e.preventDefault();
    move(k[0], k[1]);
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!crop) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, crop };
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (!start || !bitmap) return;
    // Dragging the picture right shows more of its left side: the crop moves the opposite way.
    const scale = start.crop.side / PREVIEW;
    setCrop(clampCrop({ ...start.crop, x: start.crop.x - (e.clientX - start.x) * scale, y: start.crop.y - (e.clientY - start.y) * scale }, bitmap.width, bitmap.height));
  }

  function save() {
    if (!bitmap || !crop) return;
    setStatus(null);
    setPreparing(true);
    encodePhoto(bitmap, crop)
      .then(({ full, thumb, ext }) => {
        const fd = new FormData();
        fd.append("itemId", dishId);
        fd.append("full", full, `full.${ext}`);
        fd.append("thumb", thumb, `thumb.${ext}`);
        setPreparing(false);
        startTransition(async () => {
          const r = await uploadDishPhoto(slug, null, fd);
          if (r?.ok) {
            setStatus({ kind: "ok", key: "photoSaved" });
            reset();
          } else {
            setStatus({ kind: "error", code: r?.error ?? "SERVER_ERROR" });
          }
        });
      })
      .catch((e: unknown) => {
        setPreparing(false);
        setStatus({ kind: "error", code: e instanceof PhotoPrepError ? e.code : "PHOTO_ENCODE_FAILED" });
      });
  }

  function remove() {
    setStatus(null);
    startTransition(async () => {
      const r = await removeDishPhoto(slug, dishId);
      setStatus(r.ok ? { kind: "ok", key: "photoRemoved" } : { kind: "error", code: r.error });
    });
  }

  const button = "btn btn-secondary";
  const openLabel = thumbUrl ? t("photoReplace") : t("photoAdd");
  const inputId = `photo-${dishId}`;
  return (
    <section className="dish-photo-slot" aria-labelledby={`${inputId}-h`} data-dish-photo={dishId}>
      <h4 id={`${inputId}-h`} className="text-sm font-semibold">{t("photoHeading")}</h4>
      <div className="mt-2 flex flex-wrap items-start gap-4">
        {bitmap && crop ? (
          <div className="flex flex-col gap-2">
            <canvas
              ref={canvasRef}
              tabIndex={0}
              role="img"
              aria-label={t("photoCropLabel")}
              onKeyDown={onKey}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={() => (drag.current = null)}
              onPointerCancel={() => (drag.current = null)}
              className="cursor-grab touch-none rounded-2xl active:cursor-grabbing"
              style={{ width: PREVIEW, height: PREVIEW }}
            />
            <p className="max-w-60 text-sm text-muted">{t("photoCropHint")}</p>
          </div>
        ) : (
          <DishPhoto src={thumbUrl} size={112} />
        )}

        <div className="flex flex-col items-start gap-2">
          {!thumbUrl && !bitmap && <p className="text-sm text-muted">{t("photoNone")}</p>}
          {bitmap ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
                {pending ? t("photoSaving") : t("photoSave")}
              </button>
              <button type="button" className={button} onClick={reset} disabled={busy}>
                {t("photoCancel")}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                ref={openerRef}
                type="button"
                className={button}
                aria-haspopup={android ? "dialog" : undefined}
                onClick={() => (android ? sourceRef.current?.showModal() : fileRef.current?.click())}
                disabled={demo || busy}
              >
                {openLabel}
              </button>
              {/* Opened by the button above (a real button: focusable and announced). */}
              <input
                ref={fileRef}
                id={inputId}
                type="file"
                accept="image/*"
                hidden
                tabIndex={-1}
                disabled={demo || busy}
                onChange={onPick}
              />
              {android && (
                <>
                  {/* capture: straight to the back camera. */}
                  <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} disabled={demo || busy} onChange={onPick} />
                  {/* The project's pop-up (components/confirm-dialog.tsx): Esc, Back and a backdrop tap close it. */}
                  <dialog
                    ref={sourceRef}
                    className="dialog confirm-dialog"
                    aria-labelledby={sourceTitle}
                    // Focus goes back to "Add photo" (as in ConfirmDialog).
                    onClose={() => openerRef.current?.focus()}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) e.currentTarget.close();
                    }}
                  >
                    <div className="confirm-body">
                      <h2 id={sourceTitle} className="confirm-title">{openLabel}</h2>
                      <div className="photo-source-actions">
                        <button type="button" className="btn btn-primary" onClick={() => pickFrom(cameraRef)}>{t("photoTake")}</button>
                        <button type="button" className={button} onClick={() => pickFrom(fileRef)}>{t("photoGallery")}</button>
                        <button type="button" className="btn btn-ghost" onClick={() => sourceRef.current?.close()}>{t("photoCancel")}</button>
                      </div>
                    </div>
                  </dialog>
                </>
              )}
              {thumbUrl && (
                <button type="button" className="btn btn-ghost text-danger" onClick={remove} disabled={demo || busy}>
                  {t("photoRemove")}
                </button>
              )}
            </div>
          )}
          {demo && <p className="text-sm text-muted">{tErr("DEMO_RESTRICTED")}</p>}
          {preparing && <p className="text-sm text-muted" role="status">{t("photoPreparing")}</p>}
          {status?.kind === "error" && <p role="alert" className="text-sm text-danger">{tErr(status.code)}</p>}
          {status?.kind === "ok" && <p role="status" className="text-sm text-success">{t(status.key)}</p>}
        </div>
      </div>
    </section>
  );
}

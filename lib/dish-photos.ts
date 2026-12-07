"use server";

// Dish photo server actions: the OWNER write hook (in a demo: DEMO_RESTRICTED, "This action is
// disabled in the demo."), then lib/dish-photo-core.ts with the real Blob store. Errors are codes.
// The browser sends two files it already cropped, resized and re-encoded (plan section 5); the core
// checks them again from their bytes. Request body: at most 400 KB + 80 KB, under the 1 MB default
// Server Action limit (node_modules/next/dist/docs, server-actions "Body size limit").
import { revalidatePath } from "next/cache";
import { getOwnerContextForWrite } from "@/lib/staff";
import { vercelBlobStore } from "@/lib/blob-store";
import { PHOTO_LIMITS } from "@/lib/dish-photo-rules";
import { removeDishPhotoAs, setDishPhotoAs, type PhotoResult } from "@/lib/dish-photo-core";

export type PhotoState = PhotoResult | null;

// Same as the other menu actions (lib/menu-items.ts): the customer menu reads the dishes per request.
const refresh = () => revalidatePath("/[locale]/kitchen/[slug]/menu", "page");

/** The bytes of an uploaded file, or null when it is missing or over `max` (checked before reading). */
async function fileBytes(v: FormDataEntryValue | null, max: number): Promise<Uint8Array | null | "too-large"> {
  if (!v || typeof v === "string") return null;
  if (v.size > max) return "too-large";
  return new Uint8Array(await v.arrayBuffer());
}

export async function uploadDishPhoto(slug: string, _prev: PhotoState, formData: FormData): Promise<PhotoState> {
  const staff = await getOwnerContextForWrite(slug, { demoRestricted: true }); // the write hook (lib/staff.ts)
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  const full = await fileBytes(formData.get("full"), PHOTO_LIMITS.fullMaxBytes);
  const thumb = await fileBytes(formData.get("thumb"), PHOTO_LIMITS.thumbMaxBytes);
  if (full === "too-large" || thumb === "too-large") return { ok: false, error: "PHOTO_TOO_LARGE" };
  const result = await setDishPhotoAs(staff, formData.get("itemId"), full, thumb, vercelBlobStore);
  if (result.ok) refresh();
  return result;
}

export async function removeDishPhoto(slug: string, itemId: string): Promise<PhotoResult> {
  const staff = await getOwnerContextForWrite(slug, { demoRestricted: true });
  if (!staff) return { ok: false, error: "NOT_ALLOWED" };
  if (staff.status === "refused") return { ok: false, error: staff.error };
  const result = await removeDishPhotoAs(staff, itemId, vercelBlobStore);
  if (result.ok) refresh();
  return result;
}
